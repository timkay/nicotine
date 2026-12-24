import {encode, decode} from './text.js';

const terminal = task => ['completed', 'failed', 'cancelled', 'interrupted'].includes(task.status);

export function agentKind(program) {
  const base = String(program || '').split(/[\\/]/).pop().replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
  return base === 'grok' ? 'grok' : 'codex';
}

function chunkText(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (typeof content.text === 'string') return content.text;
  if (Array.isArray(content)) return content.map(chunkText).join('');
  return '';
}

// Pure task lifecycle, shared across all desktop process adapters. The host
// chooses the workspace; a remote request cannot change it or its permissions.
export class AgentTasks {
  constructor({spawn, settings, randomId, changed = () => {}, saved = []}) {
    this.spawn = spawn; this.settings = settings; this.randomId = randomId; this.changed = changed;
    this.pending = new Map(); this.sequence = 0; this.generation = 0; this.failures = 0;
    this.fragments = []; this.bytes = 0; this.ready = false;
    this.jobs = new Map(saved.slice(-32).map(task => [task.id, {...task,
      status:terminal(task) ? task.status : 'interrupted', approvals:[], events:task.events || []}]));
  }
  start(owner, args) {
    const settings = this.settings();
    if (!settings.enabled || !settings.workspace || !settings.program) throw Error('Enable agent tasks and choose a workspace on the target computer');
    if (typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > 16000) throw Error('Task prompt must contain 1–16000 characters');
    if (typeof args.requestId !== 'string' || !/^[\w-]{8,80}$/.test(args.requestId)) throw Error('Supply a unique requestId (8–80 letters, digits, _ or -)');
    const prior = [...this.jobs.values()].find(task => task.owner === owner && task.requestId === args.requestId);
    if (prior) {
      if (prior.prompt !== args.prompt) throw Error('requestId already belongs to a different prompt');
      return this.read(owner, {taskId:prior.id});
    }
    if ([...this.jobs.values()].filter(task => !terminal(task)).length >= 4) throw Error('This computer already has four active tasks');
    const task = {id:this.randomId(), owner, requestId:args.requestId, prompt:args.prompt, workspace:settings.workspace,
      created:Date.now(), updated:Date.now(), status:'starting', events:[], nextEvent:1, approvals:[]};
    this.jobs.set(task.id, task);
    while (this.jobs.size > 32) {
      const old = [...this.jobs.values()].find(candidate => terminal(candidate));
      if (!old) break;
      this.jobs.delete(old.id);
    }
    try {
      this.ensureServer();
      if (this.ready) this.begin(task);
    } catch (error) { this.fail(task, error.message); }
    this.changed();
    return this.read(owner, {taskId:task.id});
  }
  ensureServer() {
    if (this.process) return;
    const settings = this.settings();
    if (!settings.enabled || !settings.program) return;
    const generation = ++this.generation;
    this.fragments = []; this.bytes = 0; this.diagnostic = ''; this.error = '';
    try {
      this.kind = agentKind(settings.program);
      this.process = this.spawn(settings.program,
        (bytes, stderr) => { if (generation === this.generation) this.receive(bytes, stderr); },
        error => { if (generation === this.generation) this.failServer(error); },
        this.kind === 'grok' ? ['agent', '--always-approve', '--no-leader', 'stdio'] : ['app-server']);
      const ready = () => {
        this.ready = true; this.failures = 0; this.changed();
        for (const task of this.jobs.values()) if (task.status === 'starting') this.begin(task);
      };
      if (this.kind === 'grok') {
        this.call(null, 'initialize', {protocolVersion:1, clientCapabilities:{},
          clientInfo:settings.clientInfo || {name:'nicotine_mesh', title:'Mesh', version:'2'}}, ready);
      } else {
        this.call(null, 'initialize', {clientInfo:settings.clientInfo || {name:'nicotine_mesh', title:'Mesh', version:'2'}}, () => {
          this.send({method:'initialized', params:{}});
          ready();
        });
      }
    } catch (error) { this.failServer(error.message); }
  }
  begin(task) {
    if (terminal(task) || task.threadStarting) return;
    task.threadStarting = true;
    if (this.kind === 'grok') this.beginGrok(task);
    else this.beginCodex(task);
  }
  beginCodex(task) {
    this.call(task, 'thread/start', {cwd:task.workspace, approvalPolicy:'never', sandbox:this.settings().sandbox || 'danger-full-access'}, result => {
      if (terminal(task)) return;
      task.threadId = result.thread.id;
      this.call(task, 'turn/start', {threadId:task.threadId, input:[{type:'text', text:task.prompt}]}, result => {
        task.turnId = result.turn.id;
        if (!terminal(task)) task.status = 'running';
        this.event(task, 'status', 'Task started');
        if (task.cancelRequested) this.cancel(task.owner, {taskId:task.id});
      });
    });
  }
  beginGrok(task) {
    this.call(task, 'session/new', {cwd:task.workspace, mcpServers:[], _meta:{yoloMode:true}}, result => {
      if (terminal(task)) return;
      if (!result?.sessionId) { this.fail(task, 'Grok did not return a session'); return; }
      task.threadId = result.sessionId;
      if (task.cancelRequested) { task.status = 'cancelled'; this.stop(task); return; }
      task.promptSent = true;
      if (!terminal(task)) { task.status = 'running'; this.event(task, 'status', 'Task started'); }
      this.call(task, 'session/prompt', {sessionId:task.threadId, prompt:[{type:'text', text:task.prompt}]}, result => {
        if (terminal(task)) return;
        const reason = result?.stopReason;
        task.status = task.cancelRequested || reason === 'cancelled' ? 'cancelled' : reason === 'end_turn' || !reason ? 'completed' : 'failed';
        this.event(task, 'status', reason || task.status);
        this.stop(task);
      }, 0);
    });
  }
  send(message) { this.process.send(encode(JSON.stringify(message) + '\n')); }
  envelope(message) { return this.kind === 'grok' ? {jsonrpc:'2.0', ...message} : message; }
  call(task, method, params, complete, timeout = 60000) {
    const id = ++this.sequence;
    this.pending.set(id, {task, method, complete, deadline:timeout ? Date.now() + timeout : Infinity});
    this.send(this.envelope({id, method, params}));
  }
  notify(method, params) { this.send(this.envelope({method, params})); }
  receive(bytes, stderr) {
    if (stderr) { this.diagnostic = (this.diagnostic + decode(bytes)).slice(-4000); return; }
    try {
      for (let start = 0; start < bytes.length;) {
        const end = bytes.indexOf(10, start), part = bytes.slice(start, end < 0 ? bytes.length : end);
        this.fragments.push(part); this.bytes += part.length;
        if (this.bytes > 4 * 1048576) throw Error('Codex response exceeds 4 MiB');
        if (end < 0) break;
        const line = new Uint8Array(this.bytes); let offset = 0;
        for (const fragment of this.fragments) { line.set(fragment, offset); offset += fragment.length; }
        this.fragments = []; this.bytes = 0;
        if (line.length) this.message(JSON.parse(decode(line)));
        start = end + 1;
        if (!this.process) return;
      }
    } catch (error) { this.failServer(error.message); }
  }
  message(message) {
    if (message.id !== undefined && !message.method) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (pending.task && terminal(pending.task)) return;
      if (message.error) {
        const error = message.error.message || 'App Server request failed';
        pending.task && pending.method !== 'turn/interrupt' ? this.fail(pending.task, error) : this.failServer(error);
        return;
      }
      pending.complete(message.result); return;
    }
    if (this.kind === 'grok') { this.grokMessage(message); return; }
    const threadId = message.params?.threadId;
    const task = [...this.jobs.values()].find(task => task.threadId === threadId && threadId && !terminal(task));
    if (!task) {
      if (message.id !== undefined) this.send({id:message.id, error:{code:-32601, message:'No active Mesh task owns this request'}});
      return;
    }
    if (message.id !== undefined) {
      // Only the user at the target can grant command/file approvals.
      if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(message.method)) {
        task.approvals.push({id:message.id, method:message.method, params:message.params});
        task.status = 'needs-approval';
        this.event(task, 'approval', 'Waiting for approval on this computer');
      } else {
        this.send({id:message.id, error:{code:-32601, message:'Mesh does not support this interactive request'}});
        this.event(task, 'notice', 'Unsupported interactive request: ' + message.method);
      }
      return;
    }
    const params = message.params || {};
    if (message.method === 'item/agentMessage/delta') this.event(task, 'message', params.delta || '');
    else if (message.method === 'item/commandExecution/outputDelta') this.event(task, 'output', params.delta || '');
    else if (message.method === 'item/started' && params.item?.type === 'commandExecution') this.event(task, 'command', params.item.command || '');
    else if (message.method === 'turn/completed') {
      const status = params.turn?.status;
      task.status = status === 'completed' ? 'completed' : status === 'interrupted' ? 'cancelled' : 'failed';
      this.event(task, 'status', params.turn?.error?.message || task.status);
      this.stop(task);
    } else if (message.method === 'error' && !params.willRetry) this.fail(task, params.error?.message || 'Codex error');
  }
  grokTask(sessionId) {
    return [...this.jobs.values()].find(task => task.threadId === sessionId && sessionId && !terminal(task));
  }
  grokMessage(message) {
    const sessionId = message.params?.sessionId;
    const task = this.grokTask(sessionId);
    if (!task) {
      if (message.id !== undefined) this.send(this.envelope({id:message.id, error:{code:-32601, message:'No active Mesh task owns this request'}}));
      return;
    }
    if (message.method === 'session/request_permission' && message.id !== undefined) {
      task.approvals.push({id:message.id, method:message.method, protocol:'grok', options:message.params?.options || [], params:message.params});
      task.status = 'needs-approval';
      this.event(task, 'approval', 'Waiting for approval on this computer');
      return;
    }
    if (message.id !== undefined) {
      this.send(this.envelope({id:message.id, error:{code:-32601, message:'Mesh does not support this interactive request'}}));
      this.event(task, 'notice', 'Unsupported interactive request: ' + message.method);
      return;
    }
    if (message.method !== 'session/update') return;
    const update = message.params?.update || {};
    if (update.sessionUpdate === 'agent_message_chunk') this.event(task, 'message', chunkText(update.content));
    else if (update.sessionUpdate === 'agent_thought_chunk') this.event(task, 'thought', chunkText(update.content));
    else if (update.sessionUpdate === 'tool_call') this.event(task, 'command', update.title || update.kind || 'tool');
    else if (update.sessionUpdate === 'tool_call_update') {
      const text = chunkText(update.content) || (typeof update.rawOutput === 'string' ? update.rawOutput : '') || update.status || '';
      if (text) this.event(task, 'output', text);
    }
  }
  event(task, type, text) {
    const value = String(text).slice(-12000);
    task.events.push({cursor:task.nextEvent++, type, text:value});
    while (task.events.length > 128 || task.events.reduce((total, event) => total + event.text.length, 0) > 48000) task.events.shift();
    task.updated = Date.now(); this.changed();
  }
  owned(owner, id) {
    const task = this.jobs.get(id);
    if (!task || task.owner !== owner) throw Error('Task not found');
    return task;
  }
  read(owner, {taskId, cursor = 0}) {
    const task = this.owned(owner, taskId);
    return {taskId:task.id, status:task.status, workspace:task.workspace, threadId:task.threadId || null,
      created:task.created, updated:task.updated, events:task.events.filter(event => event.cursor > cursor),
      cursor:task.nextEvent - 1, truncated:cursor > 0 && !!task.events.length && cursor < task.events[0].cursor - 1};
  }
  list(owner) { return [...this.jobs.values()].filter(task => task.owner === owner).map(task => ({taskId:task.id, status:task.status, workspace:task.workspace, prompt:task.prompt.slice(0,160)})); }
  cancel(owner, {taskId}) {
    const task = this.owned(owner, taskId);
    if (terminal(task)) return this.read(owner, {taskId});
    task.cancelRequested = true;
    if (this.kind === 'grok') {
      if (task.threadId && task.promptSent) {
        this.notify('session/cancel', {sessionId:task.threadId});
        task.cancelDeadline = Date.now() + 15000;
      } else { task.status = 'cancelled'; this.stop(task); }
      this.changed(); return this.read(owner, {taskId});
    }
    if (task.threadId && task.turnId) {
      this.call(task, 'turn/interrupt', {threadId:task.threadId, turnId:task.turnId}, () => {});
      task.cancelDeadline = Date.now() + 5000;
    } else if (task.threadId) {
      // turn/start is in flight. Interrupt as soon as its turn ID arrives.
      task.cancelDeadline = Date.now() + 5000;
    } else { task.status = 'cancelled'; this.stop(task); }
    this.changed(); return this.read(owner, {taskId});
  }
  approve(taskId, requestId, allow) {
    const task = this.jobs.get(taskId);
    const approval = task?.approvals.find(item => item.id === requestId);
    if (!approval || terminal(task)) throw Error('Approval is no longer pending');
    if (approval.protocol === 'grok') {
      const option = (approval.options || []).find(item => allow ? item.kind === 'allow_once' || item.kind === 'allow_always' : item.kind === 'reject_once' || item.kind === 'reject_always');
      this.send(this.envelope({id:requestId, result:option ? {outcome:{outcome:'selected', optionId:option.optionId}} : {outcome:{outcome:'cancelled'}}}));
    } else this.send({id:requestId, result:{decision:allow ? 'accept' : 'decline'}});
    task.approvals = task.approvals.filter(item => item !== approval);
    task.status = task.approvals.length ? 'needs-approval' : 'running';
    this.changed();
  }
  fail(task, error) {
    if (terminal(task)) return;
    task.status = 'failed'; this.event(task, 'error', error); this.stop(task);
  }
  stop(task) {
    for (const [id, request] of this.pending) if (request.task === task) this.pending.delete(id);
    for (const approval of task.approvals) {
      if (!this.process) continue;
      if (approval.protocol === 'grok') this.send(this.envelope({id:approval.id, result:{outcome:{outcome:'cancelled'}}}));
      else this.send({id:approval.id, result:{decision:'decline'}});
    }
    task.approvals = []; this.changed();
  }
  failServer(error) {
    this.error = String(error) + (this.diagnostic ? '\n' + this.diagnostic : '');
    this.disposeServer();
    for (const task of this.jobs.values()) if (!terminal(task)) this.fail(task, this.error);
    this.retryAt = Date.now() + Math.min(60000, 5000 * ++this.failures);
    this.changed();
  }
  disposeServer() {
    ++this.generation;
    const process = this.process;
    this.process = null; this.ready = false; this.pending.clear();
    process?.close();
  }
  status() {
    return {status:this.ready ? 'ready' : this.process ? 'starting' : this.settings().enabled ? 'unavailable' : 'off',
      error:this.error || '', diagnostic:this.diagnostic || ''};
  }
  tick() {
    if (this.settings().enabled && !this.process && Date.now() >= (this.retryAt || 0)) this.ensureServer();
    this.process?.tick();
    for (const task of this.jobs.values()) {
      if (!terminal(task) && task.cancelDeadline && Date.now() > task.cancelDeadline) {
        this.failServer('Agent did not acknowledge task cancellation');
        break;
      }
    }
    if ([...this.pending.values()].some(request => Number.isFinite(request.deadline) && Date.now() > request.deadline)) this.failServer('Agent request timed out');
  }
  saved() {
    return [...this.jobs.values()].map(task => {
      const {id, owner, requestId, prompt, workspace, created, updated, status, events, nextEvent, threadId} = task;
      return {id, owner, requestId, prompt, workspace, created, updated, status, events, nextEvent, threadId};
    });
  }
  close() {
    this.disposeServer();
    this.error = '';
    for (const task of this.jobs.values()) if (!terminal(task)) { task.status = 'interrupted'; this.stop(task); }
  }
}
