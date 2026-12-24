#ifndef NICOTINE_EMBEDDED_H
#define NICOTINE_EMBEDDED_H
/* One engine, owned by the calling thread. The host supplies its event loop.
 * Stop native event sources before stop(): it releases all callback thunks.
 * No window, networking, or platform application behavior belongs in this API.
 */
int n_runtime_open(const char *bundle);
/* Host-managed startup: even on error, any initialized engine stays alive for
 * native cleanup. Does not execute a queued nicotine.run() handoff. The host
 * must stop before another load/open, including after a failed load. */
int n_runtime_load(const char *bundle);
/* Owner-thread query. Zero means no JS/native invocation is on the stack;
 * it does not mean native objects have released their callback pointers. */
int n_runtime_busy(void);
int n_runtime_jobs(void);
/* Returns 2 without freeing anything during execution or on the wrong thread.
 * Returns 0 after stopping, or when no engine exists. Native event sources and
 * callback owners must already be detached by the host. */
int n_runtime_stop(void);
#endif
