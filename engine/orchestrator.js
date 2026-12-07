/**
 * 本地多 AI 协作编排引擎
 * - 通过本地浏览器扩展通道向已登录标签页派发消息并实时回收流式回复
 * - 通过本地双向信箱与 Antigravity 协同
 * - 支持自动流转 + 实时暂停/单步改词介入 + 异常挂起恢复 + 追问
 */
const crypto = require('crypto');
const {
  PROVIDERS_META,
  ROLE_INSTRUCTIONS,
  buildRoleChainPrompt,
  buildFreeChainPrompt,
  buildParallelPrompt,
  buildSynthesisPrompt,
} = require('./prompts');

function uid() {
  return crypto.randomBytes(4).toString('hex');
}

class CollaborationOrchestrator {
  constructor({ invokeProvider, submitManualBridgeReply, store, emit }) {
    this.invokeProvider = invokeProvider;
    this.submitManualBridgeReply = submitManualBridgeReply;
    this.store = store;
    this.emit = emit;

    this.current = null;
    this.state = 'idle'; // idle | running | waiting_user | completed | stopped
    this.stepByStep = false;
    this.pauseRequested = false;

    this._abortController = null;
    this._currentStepAbort = null;
    this._waitResolver = null;
  }

  getSnapshot() {
    return {
      state: this.state,
      stepByStep: this.stepByStep,
      currentDiscussion: this.current,
    };
  }

  setStepMode(enabled) {
    this.stepByStep = Boolean(enabled);
    this.emit({ type: 'engine:step-mode', stepByStep: this.stepByStep });
  }

  pause() {
    if (this.state === 'running') {
      this.pauseRequested = true;
      this.emit({
        type: 'engine:notice',
        level: 'info',
        message: '已请求暂停：当前 AI 回复完成后将停下等你审核或改词。',
      });
    }
  }

  resume(override = {}) {
    if (override && typeof override.stepByStep === 'boolean') {
      this.stepByStep = override.stepByStep;
    }
    this.pauseRequested = false;
    if (this._waitResolver) {
      const resolve = this._waitResolver;
      this._waitResolver = null;
      this.state = 'running';
      this.emit({ type: 'engine:state', state: this.state });
      resolve({ action: 'continue', ...override });
      return true;
    }
    return false;
  }

  skip() {
    if (this._waitResolver) {
      const resolve = this._waitResolver;
      this._waitResolver = null;
      this.state = 'running';
      this.emit({ type: 'engine:state', state: this.state });
      resolve({ action: 'skip' });
      return true;
    }
    if (this._currentStepAbort) {
      this._currentStepAbort.abort();
      return true;
    }
    return false;
  }

  manualSubmitReply({ content, providerId }) {
    const clean = String(content || '').trim();
    if (!clean) return false;

    if (providerId === 'antigravity' && this.submitManualBridgeReply(clean)) {
      return true;
    }

    if (this._waitResolver) {
      const resolve = this._waitResolver;
      this._waitResolver = null;
      this.state = 'running';
      this.emit({ type: 'engine:state', state: this.state });
      resolve({ action: 'manual_reply', content: clean });
      return true;
    }
    return false;
  }

  stop() {
    this.pauseRequested = false;
    if (this._currentStepAbort) this._currentStepAbort.abort();
    if (this._abortController) this._abortController.abort();
    if (this._waitResolver) {
      const resolve = this._waitResolver;
      this._waitResolver = null;
      resolve({ action: 'stop' });
    }
    this.state = 'stopped';
    if (this.current) {
      this.current.status = 'stopped';
      this.store.save(this.current);
    }
    this.emit({ type: 'engine:state', state: this.state });
  }

  pinInsight({ discussionId, text, source }) {
    const target =
      this.current && this.current.id === discussionId ? this.current : this.store.get(discussionId);
    if (!target) return null;
    target.pinnedInsights = target.pinnedInsights || [];
    const clean = String(text || '').trim();
    if (!clean) return null;
    target.pinnedInsights.push({ id: uid(), text: clean, source: source || '用户', createdAt: Date.now() });
    this.store.save(target);
    this.emit({ type: 'discussion:updated', discussion: target });
    return target;
  }

  async startSession({ task, mode = 'role_chain', participants = ['claude', 'chatgpt', 'gemini'], judgeId, rounds = 1, stepByStep = false }) {
    if (this.state === 'running' || this.state === 'waiting_user') {
      this.stop();
    }

    const cleanTask = String(task || '').trim();
    if (!cleanTask) throw new Error('任务内容不能为空');

    const valid = (participants || []).filter((p) => PROVIDERS_META[p]);
    if (valid.length === 0) throw new Error('请至少选择 1 个参与 AI');

    const chosenJudge = judgeId && PROVIDERS_META[judgeId] ? judgeId : valid[0];
    this.stepByStep = Boolean(stepByStep);
    this.pauseRequested = false;
    this._abortController = new AbortController();

    const discussion = {
      id: `disc_${Date.now()}_${uid()}`,
      task: cleanTask,
      mode,
      participants: valid,
      judgeId: chosenJudge,
      rounds: Math.max(1, Math.min(4, Number(rounds) || 1)),
      status: 'running',
      pinnedInsights: [],
      messages: [
        { id: uid(), role: 'user', content: cleanTask, round: 0, timestamp: Date.now() },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    this.current = discussion;
    this.state = 'running';
    this.store.save(discussion);
    this.emit({ type: 'discussion:started', discussion });
    this.emit({ type: 'engine:state', state: this.state });

    this._runPipeline(discussion).catch((err) => {
      if (err.code !== 'ABORTED') {
        this.emit({ type: 'engine:notice', level: 'error', message: `协作中断：${err.message}` });
      }
      this.state = 'stopped';
      discussion.status = 'stopped';
      this.store.save(discussion);
      this.emit({ type: 'engine:state', state: this.state });
    });

    return discussion;
  }

  async sendFollowUp({ discussionId, prompt, targets }) {
    if (this.state === 'running' || this.state === 'waiting_user') {
      throw new Error('当前已有协作任务在运行，请先暂停或停止');
    }

    const discussion =
      this.current && this.current.id === discussionId ? this.current : this.store.get(discussionId);
    if (!discussion) throw new Error('未找到历史讨论');

    const clean = String(prompt || '').trim();
    if (!clean) throw new Error('追问内容不能为空');

    const targetList = (targets && targets.length ? targets : discussion.participants).filter((p) => PROVIDERS_META[p]);
    if (targetList.length === 0) throw new Error('未指定有效目标 AI');

    this.current = discussion;
    this.state = 'running';
    this.pauseRequested = false;
    this._abortController = new AbortController();

    const nextRound = discussion.messages.reduce((m, x) => Math.max(m, x.round || 0), 0) + 1;
    const userMsg = { id: uid(), role: 'user', content: clean, round: nextRound, timestamp: Date.now() };
    discussion.messages.push(userMsg);
    discussion.status = 'running';
    this.store.save(discussion);

    this.emit({ type: 'message:added', message: userMsg, discussionId: discussion.id });
    this.emit({ type: 'engine:state', state: this.state });

    this._runFollowUp(discussion, clean, targetList, nextRound).catch((err) => {
      if (err.code !== 'ABORTED') {
        this.emit({ type: 'engine:notice', level: 'error', message: err.message });
      }
      discussion.status = 'completed';
      this.state = 'completed';
      this.store.save(discussion);
      this.emit({ type: 'engine:state', state: this.state });
    });

    return discussion;
  }

  async _runFollowUp(discussion, followUpText, targetList, round) {
    const signal = this._abortController.signal;
    for (const pid of targetList) {
      if (signal.aborted) return;
      const meta = PROVIDERS_META[pid];
      const prompt = buildFreeChainPrompt({
        task: `${discussion.task}\n\n【最新追问】\n${followUpText}`,
        round,
        isFirstOverall: false,
        providerName: meta.name,
        messages: discussion.messages,
        pinnedInsights: discussion.pinnedInsights,
      });
      const out = await this._executeSingleStep(discussion, {
        providerId: pid,
        roleLabel: '追问回应',
        round,
        prompt,
        isSynthesis: false,
      });
      if (out === 'stop') return;
    }
    discussion.status = 'completed';
    this.state = 'completed';
    this.store.save(discussion);
    this.emit({ type: 'discussion:completed', discussion });
    this.emit({ type: 'engine:state', state: this.state });
  }

  async _runPipeline(discussion) {
    const signal = this._abortController.signal;

    if (discussion.mode === 'parallel_synth') {
      const ok = await this._runParallel(discussion);
      if (!ok || signal.aborted) return;
    } else if (discussion.mode === 'role_chain') {
      let stepIdx = 0;
      for (let r = 1; r <= discussion.rounds; r++) {
        this.emit({ type: 'round:start', round: r, totalRounds: discussion.rounds });
        for (const pid of discussion.participants) {
          if (signal.aborted) return;
          const role = ROLE_INSTRUCTIONS[stepIdx % ROLE_INSTRUCTIONS.length];
          const prompt = buildRoleChainPrompt({
            task: discussion.task,
            stepIndex: stepIdx,
            messages: discussion.messages,
            pinnedInsights: discussion.pinnedInsights,
          });
          const out = await this._executeSingleStep(discussion, {
            providerId: pid,
            roleLabel: role.roleTitle,
            round: r,
            prompt,
            isSynthesis: false,
          });
          if (out === 'stop') return;
          stepIdx++;
        }
      }
    } else {
      let first = true;
      for (let r = 1; r <= discussion.rounds; r++) {
        this.emit({ type: 'round:start', round: r, totalRounds: discussion.rounds });
        for (const pid of discussion.participants) {
          if (signal.aborted) return;
          const meta = PROVIDERS_META[pid];
          const prompt = buildFreeChainPrompt({
            task: discussion.task,
            round: r,
            isFirstOverall: first,
            providerName: meta.name,
            messages: discussion.messages,
            pinnedInsights: discussion.pinnedInsights,
          });
          const out = await this._executeSingleStep(discussion, {
            providerId: pid,
            roleLabel: first ? '首轮主答' : '接力辩论',
            round: r,
            prompt,
            isSynthesis: false,
          });
          if (out === 'stop') return;
          first = false;
        }
      }
    }

    const aiCount = discussion.messages.filter((m) => m.role === 'assistant').length;
    if (!signal.aborted && aiCount >= 2) {
      const judgeId = discussion.judgeId || discussion.participants[0];
      const judgeMeta = PROVIDERS_META[judgeId];
      const synthPrompt = buildSynthesisPrompt({
        task: discussion.task,
        judgeName: judgeMeta.name,
        messages: discussion.messages,
        pinnedInsights: discussion.pinnedInsights,
      });
      this.emit({ type: 'synthesis:start', judgeId, judgeName: judgeMeta.name });
      const out = await this._executeSingleStep(discussion, {
        providerId: judgeId,
        roleLabel: '终审裁判 · 综合报告',
        round: discussion.rounds + 1,
        prompt: synthPrompt,
        isSynthesis: true,
      });
      if (out === 'stop') return;
    }

    if (!signal.aborted) {
      discussion.status = 'completed';
      this.state = 'completed';
      this.store.save(discussion);
      this.emit({ type: 'discussion:completed', discussion });
      this.emit({ type: 'engine:state', state: this.state });
    }
  }

  async _runParallel(discussion) {
    const signal = this._abortController.signal;
    this.emit({ type: 'round:start', round: 1, totalRounds: 1 });

    if (this.stepByStep || this.pauseRequested) {
      const dec = await this._waitForUser({
        reason: 'step_review',
        providerId: discussion.participants[0],
        roleLabel: `并行发送给 ${discussion.participants.length} 位 AI`,
        prompt: discussion.task,
        canEditProvider: false,
      });
      if (dec.action === 'stop') return false;
      if (dec.prompt) discussion.task = dec.prompt;
    }

    const jobs = discussion.participants.map(async (pid) => {
      const meta = PROVIDERS_META[pid];
      const msgId = uid();
      const prompt = buildParallelPrompt({
        task: discussion.task,
        providerName: meta.name,
        pinnedInsights: discussion.pinnedInsights,
      });

      this.emit({
        type: 'ai:start',
        msgId,
        providerId: pid,
        providerName: meta.name,
        providerIcon: meta.icon,
        roleLabel: '并行独立作答',
        round: 1,
        isSynthesis: false,
      });

      try {
        const reply = await this.invokeProvider(pid, prompt, {
          msgId,
          signal,
          onStream: (partial) => this.emit({ type: 'ai:stream', msgId, providerId: pid, content: partial }),
        });
        this._recordMessage(discussion, pid, { roleLabel: '并行独立作答', round: 1, isSynthesis: false }, reply, msgId);
      } catch (err) {
        this._recordMessage(
          discussion,
          pid,
          { roleLabel: '未能自动完成', round: 1, isSynthesis: false },
          `⚠️ ${meta.name} 未完成：${err.message}`,
          msgId
        );
      }
    });

    await Promise.allSettled(jobs);
    return !signal.aborted;
  }

  async _executeSingleStep(discussion, step) {
    const signal = this._abortController.signal;
    let activePid = step.providerId;
    let activePrompt = step.prompt;

    if (this.stepByStep || this.pauseRequested) {
      this.pauseRequested = false;
      const dec = await this._waitForUser({
        reason: 'step_review',
        providerId: activePid,
        roleLabel: step.roleLabel,
        prompt: activePrompt,
        canEditProvider: true,
      });
      if (dec.action === 'stop') return 'stop';
      if (dec.action === 'skip') return 'skip';
      if (dec.action === 'manual_reply') {
        this._recordMessage(discussion, activePid, step, dec.content);
        return 'ok';
      }
      if (dec.providerId && PROVIDERS_META[dec.providerId]) activePid = dec.providerId;
      if (typeof dec.prompt === 'string' && dec.prompt.trim()) activePrompt = dec.prompt.trim();
    }

    while (!signal.aborted) {
      const meta = PROVIDERS_META[activePid];
      const msgId = uid();
      this._currentStepAbort = new AbortController();
      const onGlobalAbort = () => this._currentStepAbort && this._currentStepAbort.abort();
      signal.addEventListener('abort', onGlobalAbort, { once: true });

      this.emit({
        type: 'ai:start',
        msgId,
        providerId: activePid,
        providerName: meta.name,
        providerIcon: meta.icon,
        roleLabel: step.roleLabel,
        round: step.round,
        isSynthesis: step.isSynthesis,
      });

      try {
        const reply = await this.invokeProvider(activePid, activePrompt, {
          msgId,
          signal: this._currentStepAbort.signal,
          onStream: (partial) => this.emit({ type: 'ai:stream', msgId, providerId: activePid, content: partial }),
        });
        signal.removeEventListener('abort', onGlobalAbort);
        this._currentStepAbort = null;
        this._recordMessage(discussion, activePid, step, reply, msgId);
        return 'ok';
      } catch (err) {
        signal.removeEventListener('abort', onGlobalAbort);
        this._currentStepAbort = null;

        if (signal.aborted) return 'stop';
        if (err.code === 'ABORTED') {
          this.emit({ type: 'ai:skipped', msgId, providerId: activePid });
          return 'skip';
        }

        this.emit({ type: 'ai:paused_error', msgId, providerId: activePid, error: err.message });
        const dec = await this._waitForUser({
          reason: 'action_required',
          errorMessage: err.message,
          providerId: activePid,
          roleLabel: step.roleLabel,
          prompt: activePrompt,
          canEditProvider: true,
        });
        if (dec.action === 'stop') return 'stop';
        if (dec.action === 'skip') return 'skip';
        if (dec.action === 'manual_reply') {
          this._recordMessage(discussion, activePid, step, dec.content, msgId);
          return 'ok';
        }
        if (dec.providerId && PROVIDERS_META[dec.providerId]) activePid = dec.providerId;
        if (typeof dec.prompt === 'string' && dec.prompt.trim()) activePrompt = dec.prompt.trim();
      }
    }
    return 'stop';
  }

  _recordMessage(discussion, providerId, step, content, existingMsgId) {
    const meta = PROVIDERS_META[providerId];
    const msg = {
      id: existingMsgId || uid(),
      role: 'assistant',
      providerId,
      providerName: meta.name,
      providerIcon: meta.icon,
      roleLabel: step.roleLabel,
      round: step.round,
      content,
      isSynthesis: Boolean(step.isSynthesis),
      timestamp: Date.now(),
    };
    discussion.messages.push(msg);
    this.store.save(discussion);
    this.emit({ type: 'ai:end', msgId: msg.id, message: msg });
  }

  _waitForUser(payload) {
    this.state = 'waiting_user';
    this.emit({ type: 'engine:state', state: this.state });
    this.emit({ type: 'step:review', ...payload });
    return new Promise((resolve) => {
      this._waitResolver = resolve;
    });
  }
}

module.exports = { CollaborationOrchestrator };
