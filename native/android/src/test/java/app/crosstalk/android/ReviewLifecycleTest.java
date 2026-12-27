package app.crosstalk.android;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InterruptedIOException;

public class ReviewLifecycleTest {
    @org.junit.Test public void closeAlsoInterruptsProviderStreams() throws Exception {
        TransferLease lease = new TransferLease();
        java.util.concurrent.CountDownLatch closed = new java.util.concurrent.CountDownLatch(2);
        lease.stream(new ByteArrayInputStream(new byte[0]) {
            @Override public void close() { closed.countDown(); }
        });
        lease.watchOutput(closed::countDown);
        lease.close();
        if (!closed.await(4, java.util.concurrent.TimeUnit.SECONDS))
            throw new AssertionError("A blocked provider would still own an open stream");
    }

    @org.junit.Test public void signOutDuringRead() throws Exception {
        TransferLease lease = new TransferLease();
        int[] calls = {0};
        lease.bind(() -> calls[0]++);
        InputStream source = new ByteArrayInputStream(new byte[32]) {
            @Override public int read(byte[] value, int offset, int size) {
                lease.close();
                return super.read(value, offset, size);
            }
        };
        ByteArrayOutputStream destination = new ByteArrayOutputStream();
        try (InputStream data = lease.stream(source)) {
            byte[] block = new byte[8192];
            int n;
            while ((n = data.read(block)) != -1) destination.write(block, 0, n);
            throw new AssertionError("Cancellation did not interrupt the copy");
        } catch (InterruptedIOException expected) {
            if (destination.size() != 0) throw new AssertionError("A late chunk was saved");
        }
        lease.close();
        if (calls[0] != 1) throw new AssertionError("Expected one network cancellation");
        try {
            lease.bind(() -> {});
            throw new AssertionError("A new call started after sign-out");
        } catch (InterruptedIOException expected) {
            // A blocked worker must not reopen the old session.
        }
    }
}
