# Node filesystem descriptors

These adapters implement Node-compatible descriptors in shared JavaScript,
using installed libc or the Windows CRT through Nicotine's generic native
interop. They are selected with the normal platform bundler; they do not add
filesystem policy to the runtime or generic command-line host.

The same adapter selects the runner's filesystem host. On Windows it applies
Node's drive-relative and namespaced path rules before disk access. On POSIX
the runner uses the existing console file operations.

`fs.js` owns argument validation, Node errors, deferred callbacks and FileHandle
methods. POSIX opens forward numeric flags unchanged, including exclusive-create
and no-follow flags used by durable cache writers. Descriptor reads with an
explicit position preserve the descriptor offset. Windows uses noninheritable,
binary CRT descriptors and synchronous save/seek/restore for positioned I/O;
these operations do not yield between changing and restoring the offset.

These APIs remain synchronous native disk operations with deferred JavaScript
callbacks, rather than a worker-thread I/O implementation. They cover the
original link-preview cache's descriptor requirements, not every Node fs API.

Verification: `python3 -m unittest
tests.test_node_compat.CompatibilityTests.test_descriptor_file_handles` compares
stock Node and NodeBox, including actual no-follow symlink refusal on POSIX.
Mac and Windows adapters require validation on their respective systems.
