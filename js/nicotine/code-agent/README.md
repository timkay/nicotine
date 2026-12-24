# Shared coding-agent client

`tasks.js` owns the Codex App Server and Grok ACP task lifecycles, JSONL framing,
streaming events, approvals, cancellation, and saved task records. `process.js`
selects the existing native desktop transport; `detect.js` locates installed
CLIs without reading credentials. Mesh and Dashboard import this implementation.
Mesh's previous paths are compatibility re-exports.

Callers supply workspace/program settings and task ownership. Optional
`clientInfo` identifies the calling application to the backend. Optional
`sandbox` sets Codex's thread policy; the unchanged Mesh default is
`danger-full-access`, while Dashboard requests `workspace-write`.
Grok's stdio flags and approval protocol retain their existing behavior.

The process adapter owns its child tree and closes it on shutdown. The task
model supports up to four concurrent tasks and retains bounded output. Linux
and macOS use native event-loop pipe watches; Windows polls overlapped pipes.
Mobile transports reject agent hosting. Existing Mesh tests exercise the
shared code through the forwarding modules.
# Windows worker ownership

Windows 10+ workers are assigned to a kill-on-close job in `CreateProcessW` via
the startup job-list attribute. Assignment happens before the suspended worker
can run, so loss of the owner between creation and resume cannot orphan it.
Existing stdin/stdout/stderr pipes and command arguments are retained. No native
runtime or platform host changes are involved. Validate normal close and forced
owner termination with `python tools/test_agent_process_windows.py --runtime
.cache/development-windows/nicotine.exe --output .cache/agent-job-test`.
