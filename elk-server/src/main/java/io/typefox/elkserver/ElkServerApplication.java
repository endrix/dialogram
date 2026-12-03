// SPDX-License-Identifier: EPL-2.0
/*
 * The ELK layout server: TypeFox's elk-server 0.2.0, with the gzip-framed socket
 * mode added for ascpp-graph-sprotty (af9cc65). Recovered from the shipped
 * elk-server-0.2.0-all.jar (decompiled with CFR 0.152), its logic, wire format and
 * log lines unchanged; see ../../../../../../README.md.
 */
package io.typefox.elkserver;

import java.io.IOException;
import java.util.Arrays;
import java.util.List;

public class ElkServerApplication {

    public static void main(String[] args) {
        List<String> argsList = Arrays.asList(args);
        boolean stdio = argsList.contains("--stdio");
        boolean socket = argsList.contains("--socket");
        if (!stdio && !socket) {
            System.err.println("The server must be started with either --stdio or --socket argument.");
            System.exit(1);
        }
        if (stdio && socket) {
            System.err.println("The --stdio and --socket arguments cannot be used at the same time.");
            System.exit(1);
        }
        if (stdio) {
            new StdioElkServer().start();
        }
        if (socket) {
            if (argsList.contains("--end-with-stdin")) {
                endWithStandardInput();
            }
            new GzipFramedSocketElkServer().start();
        }
    }

    /**
     * Ends the server when its standard input closes ({@code --end-with-stdin},
     * with {@code --socket}). The process that started the server holds the
     * other end and sends nothing, so the input closes when that process is
     * gone, however it went. A socket server hears nothing else of it: one
     * whose host was killed stayed for good, with its heap.
     */
    private static void endWithStandardInput() {
        Thread watch = new Thread(() -> {
            try {
                while (System.in.read() != -1) {
                    // Nothing is sent. Whatever arrives is skipped.
                }
            } catch (IOException closed) {
                // An input that fails is one that is gone.
            }
            // Said for a host that is still there: one that started the server
            // through a wrapper which does not pass its input on would see it
            // end as it started, with no reason.
            System.err.println("The standard input closed (--end-with-stdin): the process that started the server is gone, the server ends.");
            // No layout under way is worth finishing: nobody is left to read it.
            Runtime.getRuntime().halt(0);
        }, "end-with-stdin");
        watch.setDaemon(true);
        watch.start();
    }
}
