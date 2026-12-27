package app.crosstalk.android;

import java.io.Closeable;
import java.io.FilterInputStream;
import java.util.concurrent.CompletableFuture;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.io.IOException;

/** Sign-out can race the network call itself or a blocking read already in progress. */
final class TransferLease {
    private volatile boolean closed;
    private Runnable abort;
    private Closeable reader;
    private Closeable writer;

    synchronized void watchOutput(Closeable output) throws InterruptedIOException {
        check();
        writer = output;
    }

    // Some content providers can stall in read() or write(). Closing their
    // descriptors must never block the UI or delay cancellation of the other end.
    private static void closeAsync(Closeable stream) {
        if (stream != null) CompletableFuture.runAsync(() -> {
            try { stream.close(); } catch (IOException ignored) { }
        });
    }

    synchronized void bind(Runnable cancel) throws InterruptedIOException {
        check();
        abort = cancel;
    }

    synchronized void close() {
        closed = true;
        if (abort != null) abort.run();
        abort = null;
        closeAsync(reader);
        closeAsync(writer);
        reader = writer = null;
    }

    void check() throws InterruptedIOException {
        if (closed) throw new InterruptedIOException("Transfer cancelled");
    }

    synchronized InputStream stream(InputStream source) throws InterruptedIOException {
        if (closed) {
            closeAsync(source);
            throw new InterruptedIOException("Transfer cancelled");
        }
        reader = source;
        return new FilterInputStream(source) {
            @Override public int read() throws IOException {
                check();
                int value = super.read();
                check();
                return value;
            }
            @Override public int read(byte[] data, int start, int length) throws IOException {
                check();
                int count = super.read(data, start, length);
                check();
                return count;
            }
        };
    }
}
