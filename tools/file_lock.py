"""Serialize cooperating build processes using a stable lock file."""
from contextlib import ExitStack, contextmanager
import os


@contextmanager
def file_lock(path, *, wait=True):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('a+b') as lock:
        if os.name == 'nt':
            import msvcrt
            lock.seek(0)
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK if wait else msvcrt.LK_NBLCK, 1)
            except PermissionError as error:
                if wait:
                    raise
                raise BlockingIOError(f'Lock is busy: {path}') from error
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


_active_deploy_locks = set()


def owns_deploy_lock(path):
    return (os.getpid(), path.resolve()) in _active_deploy_locks


@contextmanager
def deploy_locks(*paths):
    with ExitStack() as stack:
        for path in sorted({path.resolve() for path in paths}):
            try:
                stack.enter_context(file_lock(path, wait=False))
            except BlockingIOError as error:
                raise BlockingIOError(f'Cannot acquire deployment lock {path}: {error}') from error
            owner = (os.getpid(), path)
            _active_deploy_locks.add(owner)
            stack.callback(_active_deploy_locks.remove, owner)
        yield
