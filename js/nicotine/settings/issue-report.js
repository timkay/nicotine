import {githubIssue, issueRepository, reportedIssueNumber} from './report-destination.js';
import {AsyncFetch} from '../../network/async-fetch.js';
import {utf8, wide} from '../text.js';
import {Storage} from '../storage.js';
import {AgentProcess} from '../code-agent/process.js';
import {openURL} from '../open-url.js';
import {runtimeVersion} from '../runtime-version.js';
import {appVersion} from '../app-version.js';
import {reportSystem} from './report-system.js';

const service = 'https://nicotine.thingcontrol.com/reports/';
const api = 'https://api.github.com';
const devicePage = 'https://github.com/login/device';

// This object lives in the application. Only view() goes to the presenter.
export class IssueReport {
  constructor(owner, snapshot, app) {
    this.app = app;
    const updates = snapshot?.updates;
    this.description = '';
    this.login = '';
    this.asUser = false;
    this.status = '';
    this.jobs = new Set();
    this.diagnostics = Object.entries({App:owner?.title || 'Settings', 'App version':updates?.installed || appVersion(),
      Nicotine:updates?.runtime || runtimeVersion,...reportSystem()}).filter(([,v]) => v).map(([k,v]) => k + ': ' + v).join('\n');
    const components = (snapshot?.appSettings || []).filter(row => row.type === 'label' && row.diagnostic === true);
    if (components.length) this.diagnostics += '\n\nOptional components\n' + components.map(row => row.label).join('\n');
    this.findAccount();
  }
  findAccount() {
    if (!['windows','linux','macos'].includes(nicotine.platform)) return;
    const store = new Storage(), win = nicotine.platform === 'windows';
    const paths = win ? [store.environment('ProgramFiles') + '/GitHub CLI/gh.exe'] :
      ['/usr/bin/gh','/opt/homebrew/bin/gh','/usr/local/bin/gh','/bin/gh'];
    const path = paths.find(p => win ? store.kernel.u32.GetFileAttributesW(wide(p)) !== 0xffffffff : !store.libc.access(p,1));
    if (!path) return;
    let output = '';
    try {
      this.cli = new AgentProcess(path,(chunk, stderr) => {
        if (!stderr && output.length < 1024) output += utf8(chunk);
      }, () => {
        const token = output.trim();
        output = '';
        this.cli = null;
        if (/^[\w.-]{10,512}$/.test(token)) this.identify(token, false);
      }, ['auth','token','--hostname','github.com']);
    } catch { /* An account can also be authorized in the browser. */ }
  }
  request(url, data, token, done, failed = e => { this.status = e.message; }) {
    try {
      const headers = {Accept:'application/json','User-Agent':'Nicotine issue reporter'};
      if (token) headers.Authorization = 'Bearer ' + token;
      if (data) headers['Content-Type'] = 'application/json';
      const fetch = new AsyncFetch(url,{method:data ? 'POST' : 'GET',headers,body:data ? JSON.stringify(data) : undefined,
        maxBytes:65536,timeoutMs:30000});
      this.jobs.add({fetch,done,failed});
    } catch (e) { failed(e); }
  }
  identify(token, interactive) {
    this.request(api + '/user', null, token, user => {
      if (!interactive && this.login) return;
      if (typeof user?.login !== 'string' || !/^[a-z\d-]+$/i.test(user.login))
        throw Error('GitHub returned an invalid account.');
      this.login = user.login; this.token = token;
      if (interactive) this.status = 'Signed in as @' + this.login;
    }, e => { if (interactive) this.status = e.message; });
  }
  poll() {
    this.cli?.tick();
    for (const job of [...this.jobs]) {
      job.fetch.poll();
      if (!job.fetch.done) continue;
      this.jobs.delete(job);
      try {
        if (job.fetch.error) throw job.fetch.error;
        const {status,bytes} = job.fetch.result;
        let value;
        try { value = JSON.parse(utf8(bytes)); } catch { throw Error('Reporting request failed (HTTP ' + status + ').'); }
        if (status < 200 || status >= 300) throw Error(value.error || value.message || 'Request failed (HTTP ' + status + ').');
        job.done(value);
      } catch (e) { job.failed(e); }
    }
    if (this.device && Date.now() >= this.device.next) this.checkDevice();
  }
  signIn() {
    if (this.device || this.signing) return;
    this.signing = true;
    const failed = e => { this.signing = false; this.status = e.message; };
    this.request(service + 'config',null,null, config => {
      if (!config.clientId) throw Error('GitHub browser sign-in has not been configured.');
      this.clientId = config.clientId;
      this.request('https://github.com/login/device/code',{client_id:this.clientId},null, code => {
        if (!code.device_code || !code.user_code) throw Error('GitHub did not start sign-in.');
        this.signing = false;
        const interval = Math.max(5,Number(code.interval)||5)*1000;
        this.device = {code:code.device_code, interval, next:Date.now()+interval, expires:Date.now()+code.expires_in*1000};
        this.status = 'Enter ' + code.user_code + ' at github.com/login/device.';
        openURL(devicePage,this.app);
      },failed);
    },failed);
  }
  checkDevice() {
    const device = this.device;
    if (Date.now() >= device.expires) { this.device = null; this.status = 'GitHub sign-in expired.'; return; }
    device.next = Infinity;
    this.request('https://github.com/login/oauth/access_token',{client_id:this.clientId,device_code:device.code,
      grant_type:'urn:ietf:params:oauth:grant-type:device_code'},null,result => {
      if (result.error === 'authorization_pending' || result.error === 'slow_down') {
        if (result.error === 'slow_down') device.interval += 5000;
        device.next = Date.now()+device.interval;
        return;
      }
      this.device = null;
      if (!result.access_token) throw Error(result.error_description || 'GitHub sign-in ended.');
      this.identify(result.access_token,true);
    }, e => { this.device = null; this.status = e.message; });
  }
  act(action, value) {
    if (action === 'description') {
      this.description = String(value).slice(0,4000);
      return;
    }
    if (action === 'as-user') { this.asUser = !!value && !!this.login; return; }
    if (action === 'sign-in') { this.signIn(); return; }
    if (action === 'open') { if (this.issue) openURL(this.issue,this.app); return; }
    if (!['submit','diagnose'].includes(action) || this.busy) return;
    const description = this.description.trim();
    if (!description) { this.status = 'Describe the issue first.'; return; }
    if (action === 'submit' && this.alreadySubmitted()) return;
    const report = {description, diagnostics:this.diagnostics};
    const diagnosing = action === 'diagnose';
    const fail = e => { this.busy = false; this.status = e.message; };
    this.status = diagnosing ? 'Diagnosing…' : 'Submitting…'; this.busy = true;
    const finish = result => {
      if (diagnosing) {
        if (typeof result.diagnosis !== 'string' || !result.diagnosis) throw Error('No diagnosis was returned.');
        this.status = result.diagnosis;
      } else {
        const number = reportedIssueNumber(result.html_url);
        if (!number) throw Error('GitHub did not return a valid issue link. Check the issue tracker before retrying.');
        this.submittedDescription = description;
        this.issue = result.html_url;
        this.status = `Issue #${number} created.`;
      }
      this.busy = false;
    };
    if (diagnosing) { this.request(service + 'diagnose',report,null,finish,fail); return; }
    const token = this.asUser ? this.token : null;
    if (this.asUser && !token) { fail(Error('Sign in to GitHub first.')); return; }
    if (!token) { this.request(service + 'create',report,null,finish,fail); return; }
    this.request(api + '/repos/' + issueRepository + '/issues',githubIssue(report),token,finish,fail);
  }
  alreadySubmitted() {
    return this.description.trim() === this.submittedDescription;
  }
  view() {
    return {diagnostics:this.diagnostics, login:this.login, asUser:this.asUser, busy:!!this.busy,
      signing:!!(this.signing || this.device), status:this.status, alreadySubmitted:this.alreadySubmitted(), issue:this.issue || ''};
  }
  close() {
    const cli = this.cli;
    this.cli = null;
    this.token = null;
    this.device = null;
    try { cli?.close(); }
    catch { console.error('Issue report could not close the account lookup process.'); }
    for (const job of this.jobs) {
      this.jobs.delete(job);
      try { job.fetch.cancel(); }
      catch { console.error('Issue report could not cancel an outstanding request.'); }
    }
  }
}
