# Windows 原生 .NET UI Automation 控件树助手（零第三方依赖）
# 支持操作：
#   scan                         - 扫描桌面上正在运行的 AI 软件顶层窗口
#   snapshot -Hwnd <int>         - 读取窗口 UIA 文本控件树（按视觉顺序返回去重文本块）
#   dump_tree -Hwnd <int>        - 导出窗口控件树诊断信息 JSON（辅助外置 adapters.json 选择器维护）
#   focus -Hwnd <int>            - 将指定桌面软件窗口置前
#   send -Hwnd <int> -PromptFile <path> - 精准定位 Edit/Document 输入框并发送消息（前台兜底模式）

param(
  [Parameter(Mandatory=$true)][string]$Action,
  [long]$Hwnd = 0,
  [string]$PromptFile = "",
  [int]$MaxNodes = 350
)

$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class Win32Uia {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
}
"@

function Emit-Json($obj) {
  $obj | ConvertTo-Json -Depth 6 -Compress
}

if ($Action -eq "scan") {
  $results = New-Object System.Collections.ArrayList
  $cb = [Win32Uia+EnumWindowsProc]{
    param([IntPtr]$h, [IntPtr]$l)
    if (-not [Win32Uia]::IsWindowVisible($h)) { return $true }
    $sb = New-Object System.Text.StringBuilder 512
    [void][Win32Uia]::GetWindowText($h, $sb, 512)
    $title = $sb.ToString().Trim()
    if ([string]::IsNullOrWhiteSpace($title)) { return $true }
    [uint32]$procId = 0
    [void][Win32Uia]::GetWindowThreadProcessId($h, [ref]$procId)
    $pname = ""
    try { $pname = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch {}
    # 过滤常见浏览器进程，避免把浏览器标签页误认成独立桌面软件
    if ($pname -match '^(chrome|msedge|firefox|brave|opera|explorer)$') { return $true }
    [void]$results.Add(@{
      hwnd = $h.ToInt64()
      pid = [int]$procId
      processName = $pname
      title = $title
    })
    return $true
  }
  [void][Win32Uia]::EnumWindows($cb, [IntPtr]::Zero)
  Emit-Json @{ ok = $true; windows = $results }
  exit 0
}

if ($Action -eq "focus") {
  $ptr = [IntPtr]$Hwnd
  if ([Win32Uia]::IsIconic($ptr)) { [void][Win32Uia]::ShowWindow($ptr, 9) }
  [void][Win32Uia]::SetForegroundWindow($ptr)
  Emit-Json @{ ok = $true }
  exit 0
}

function Get-WindowTexts([IntPtr]$ptr) {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($ptr)
  if ($null -eq $root) { return @() }
  $condText = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Text
  )
  $condDoc = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Document
  )
  $orCond = New-Object System.Windows.Automation.OrCondition($condText, $condDoc)
  $nodes = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $orCond)

  $blocks = New-Object System.Collections.ArrayList
  $seen = New-Object System.Collections.Generic.HashSet[string]
  $maxNodes = [Math]::Min($nodes.Count, 1200)
  for ($i = 0; $i -lt $maxNodes; $i++) {
    try {
      $el = $nodes[$i]
      $txt = ""
      $tp = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp)) {
        $txt = $tp.DocumentRange.GetText(12000)
      }
      if ([string]::IsNullOrWhiteSpace($txt)) {
        $txt = $el.Current.Name
      }
      if (-not [string]::IsNullOrWhiteSpace($txt)) {
        $clean = $txt.Trim()
        if ($clean.Length -ge 2 -and $seen.Add($clean)) {
          [void]$blocks.Add($clean)
        }
      }
    } catch {}
  }
  return $blocks
}

if ($Action -eq "snapshot") {
  $ptr = [IntPtr]$Hwnd
  $blocks = Get-WindowTexts $ptr
  Emit-Json @{ ok = $true; blocks = $blocks }
  exit 0
}

if ($Action -eq "dump_tree") {
  $ptr = [IntPtr]$Hwnd
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($ptr)
  if ($null -eq $root) {
    Emit-Json @{ ok = $false; error = "无法读取目标窗口句柄 ($Hwnd)" }
    exit 1
  }
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $items = New-Object System.Collections.ArrayList
  $limit = [Math]::Min($all.Count, [Math]::Max(50, $MaxNodes))
  for ($i = 0; $i -lt $limit; $i++) {
    try {
      $el = $all[$i]
      $c = $el.Current
      $r = $c.BoundingRectangle
      $namePreview = ""
      if (-not [string]::IsNullOrWhiteSpace($c.Name)) {
        $cleanName = ($c.Name -replace '\s+', ' ').Trim()
        $namePreview = if ($cleanName.Length -gt 80) { $cleanName.Substring(0, 80) + "..." } else { $cleanName }
      }
      $patterns = @()
      foreach ($p in $el.GetSupportedPatterns()) {
        $patterns += ($p.ProgrammaticName -replace 'Identifiers\.Pattern$', '')
      }
      [void]$items.Add(@{
        index = $i
        controlType = $c.ControlType.ProgrammaticName
        automationId = $c.AutomationId
        className = $c.ClassName
        namePreview = $namePreview
        isEnabled = $c.IsEnabled
        isOffscreen = $c.IsOffscreen
        bounds = @{
          left = [Math]::Round($r.Left, 1)
          top = [Math]::Round($r.Top, 1)
          width = [Math]::Round($r.Width, 1)
          height = [Math]::Round($r.Height, 1)
        }
        patterns = $patterns
      })
    } catch {}
  }
  Emit-Json @{
    ok = $true
    hwnd = $Hwnd
    rootName = $root.Current.Name
    rootClassName = $root.Current.ClassName
    totalDescendants = $all.Count
    exportedNodes = $items.Count
    nodes = $items
  }
  exit 0
}

if ($Action -eq "send") {
  $ptr = [IntPtr]$Hwnd
  if (-not (Test-Path $PromptFile)) {
    Emit-Json @{ ok = $false; error = "PromptFile not found" }
    exit 1
  }
  $promptText = [System.IO.File]::ReadAllText($PromptFile, [System.Text.Encoding]::UTF8)

  if ([Win32Uia]::IsIconic($ptr)) { [void][Win32Uia]::ShowWindow($ptr, 9) }
  [void][Win32Uia]::SetForegroundWindow($ptr)
  Start-Sleep -Milliseconds 350

  $root = [System.Windows.Automation.AutomationElement]::FromHandle($ptr)
  if ($null -eq $root) {
    Emit-Json @{ ok = $false; error = "无法读取目标软件窗口句柄" }
    exit 1
  }

  # 查找可见的 Edit 控件（取屏幕最靠下的那个，通常就是底部聊天输入框）
  $condEdit = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Edit
  )
  $edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condEdit)
  $targetEdit = $null
  $maxBottom = -1.0

  for ($i = 0; $i -lt $edits.Count; $i++) {
    try {
      $e = $edits[$i]
      if (-not $e.Current.IsEnabled -or $e.Current.IsOffscreen) { continue }
      $rect = $e.Current.BoundingRectangle
      if ($rect.Width -lt 80 -or $rect.Height -lt 16) { continue }
      if ($rect.Bottom -gt $maxBottom) {
        $maxBottom = $rect.Bottom
        $targetEdit = $e
      }
    } catch {}
  }

  if ($null -eq $targetEdit) {
    Emit-Json @{ ok = $false; error = "未能在该桌面软件窗口内找到输入框控件（请确认处于聊天界面且未最小化）" }
    exit 1
  }

  # 聚焦输入框
  try { $targetEdit.SetFocus() } catch {}
  Start-Sleep -Milliseconds 180

  # 优先尝试直接通过 ValuePattern 写入；若为富文本不支持则用临时剪贴板粘贴并还原原剪贴板
  $usedValuePattern = $false
  $vp = $null
  if ($targetEdit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
    try {
      if (-not $vp.Current.IsReadOnly) {
        $vp.SetValue($promptText)
        $usedValuePattern = $true
      }
    } catch {}
  }

  if (-not $usedValuePattern) {
    $oldClip = ""
    try { $oldClip = [System.Windows.Forms.Clipboard]::GetText() } catch {}
    [System.Windows.Forms.Clipboard]::SetText($promptText)
    Start-Sleep -Milliseconds 120
    [System.Windows.Forms.SendKeys]::SendWait("^a")
    Start-Sleep -Milliseconds 80
    [System.Windows.Forms.SendKeys]::SendWait("^v")
    Start-Sleep -Milliseconds 250
    try {
      if ($oldClip) { [System.Windows.Forms.Clipboard]::SetText($oldClip) }
    } catch {}
  }

  Start-Sleep -Milliseconds 200
  [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
  Emit-Json @{ ok = $true; method = $(if ($usedValuePattern) { "value_pattern" } else { "uia_focus_paste" }) }
  exit 0
}

Emit-Json @{ ok = $false; error = "Unknown action" }
exit 1
