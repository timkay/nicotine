package org.nicotine.runtime;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;

/** Generic engine entry points and Java interface forwarding. No Android APIs. */
public final class Bridge {
    private static final ConcurrentHashMap<Long, Executor> asynchronous = new ConcurrentHashMap<>();
    private Bridge() {}

    public static native void start(String bundle, Object host);
    public static native void stop();
    public static native void pump();

    /** Run a packaged module on this background thread in a fresh engine.
     * The entry receives (null, references) and returns a Java object or null. */
    public static native Object callWorker(byte[] modules, String entry, Object... references);
    public static native Object dispatch(long callback, String method, Object[] arguments);

    /** Register the executor belonging to a JavaScript engine's owner thread. */
    public static void registerAsync(long callback, Executor executor) {
        if (executor == null || asynchronous.putIfAbsent(callback, executor) != null)
            throw new IllegalArgumentException("Invalid asynchronous callback registration");
    }

    public static void unregisterAsync(long callback) { asynchronous.remove(callback); }

    /** Void callbacks may arrive on a platform thread and run later on the owner. */
    public static void dispatchAsync(long callback, String method, Object[] arguments) {
        Executor executor = asynchronous.get(callback);
        if (executor == null) return;
        executor.execute(() -> {
            if (asynchronous.get(callback) == executor) dispatch(callback, method, arguments);
        });
    }

    public static Object proxy(Class<?>[] interfaces, long callback) {
        InvocationHandler handler = (object, method, arguments) -> {
            if (method.getDeclaringClass() == Object.class) {
                switch (method.getName()) {
                    case "equals": return object == arguments[0];
                    case "hashCode": return System.identityHashCode(object);
                    case "toString": return "Nicotine proxy " + callback;
                    default: throw new AssertionError(method);
                }
            }
            Object result = dispatch(callback, method.getName(), arguments);
            Class<?> type = method.getReturnType();
            if (type == void.class) return null;
            if (result instanceof Number) {
                Number value = (Number) result;
                if (type == byte.class) return value.byteValue();
                if (type == short.class) return value.shortValue();
                if (type == int.class) return value.intValue();
                if (type == long.class) return value.longValue();
                if (type == float.class) return value.floatValue();
                if (type == double.class) return value.doubleValue();
                if (type == char.class) return (char) value.intValue();
            }
            return result;
        };
        return Proxy.newProxyInstance(Bridge.class.getClassLoader(), interfaces, handler);
    }
}
