@echo off
chcp 65001 >nul
echo ============================================================
echo   按需以 CDP 后台静默模式启动你的桌面 Electron AI 软件
echo   （保留原登录态、免重登、不抢鼠标键盘、支持后台并行）
echo   提示：省内存起见，只按对应数字启动你这次想用的 1~2 个即可！
echo ============================================================
echo.
echo   [1] 启动 Kimi (CDP 端口 9231)
echo   [2] 启动 DeepSeek (CDP 端口 9232)
echo   [3] 启动 Gemini (CDP 端口 9233)
echo   [4] 启动 Grok (CDP 端口 9236)
echo   [5] 启动 豆包桌面版 (CDP 端口 9237)
echo   [0] 退出
echo.
:menu
set /p choice=请输入编号并回车（可连续选多个，输入 0 结束）: 
if "%choice%"=="0" exit /b 0
if "%choice%"=="1" (
    if exist "%USERPROFILE%\Kimi\Kimi.exe" (
        start "" "%USERPROFILE%\Kimi\Kimi.exe" --remote-debugging-port=9231
    ) else if exist "%LOCALAPPDATA%\Programs\Kimi\Kimi.exe" (
        start "" "%LOCALAPPDATA%\Programs\Kimi\Kimi.exe" --remote-debugging-port=9231
    ) else (
        echo [提示] 未在默认目录找到 Kimi.exe，请在控制台「设置」里自定义路径。
    )
)
if "%choice%"=="2" (
    if exist "%LOCALAPPDATA%\Programs\DeepSeek\DeepSeek.exe" (
        start "" "%LOCALAPPDATA%\Programs\DeepSeek\DeepSeek.exe" --remote-debugging-port=9232
    ) else if exist "D:\deepseek\DeepSeek Harness.exe" (
        start "" "D:\deepseek\DeepSeek Harness.exe" --remote-debugging-port=9232
    ) else (
        echo [提示] 未在默认目录找到 DeepSeek 客户端，请在控制台「设置」里自定义路径。
    )
)
if "%choice%"=="3" (
    if exist "%LOCALAPPDATA%\Google\Gemini\Gemini.exe" (
        start "" "%LOCALAPPDATA%\Google\Gemini\Gemini.exe" --remote-debugging-port=9233
    ) else (
        echo [提示] 未在默认目录找到 Gemini.exe，请在控制台「设置」里自定义路径。
    )
)
if "%choice%"=="4" (
    if exist "%LOCALAPPDATA%\Grok\grok-app.exe" (
        start "" "%LOCALAPPDATA%\Grok\grok-app.exe" --remote-debugging-port=9236
    ) else (
        echo [提示] 未在默认目录找到 grok-app.exe，请在控制台「设置」里自定义路径。
    )
)
if "%choice%"=="5" (
    if exist "%LOCALAPPDATA%\Doubao\Application\Doubao.exe" (
        start "" "%LOCALAPPDATA%\Doubao\Application\Doubao.exe" --remote-debugging-port=9237
    ) else (
        echo [提示] 未在默认目录找到 Doubao.exe，请在控制台「设置」里自定义路径。
    )
)
echo 已处理！回到控制台点「扫描桌面 AI 软件」即可看到 CDP 绿灯。
echo.
goto menu
