# ELK server

`elk-server-0.4.0-all.jar` is the Java ELK layout server the diagram server
uses for large graphs (`src/server/elk-server/`). A product ships it by
copying this file into its extension and naming it in its profile
(`elkServer: { jar: 'resources/elk-server/elk-server-0.4.0-all.jar' }`).

- What it is: TypeFox's elk-server (`io.typefox.elkserver`) with the
  gzip-framed socket mode added for ascpp-graph-sprotty (`af9cc65`), built as
  one fat jar from the source in [`elk-server/`](../../../../elk-server) at
  the repository root, recovered from the 0.2.0 jar.
- ELK: **0.12.2**, the release the platform's elkjs (pinned at 0.12.2) is
  built from, so the two engines lay a graph out alike;
  `test/elk-server-parity.test.ts` holds them to it. Raise elkjs and the
  jar's ELK together.
- SHA-256: `de39008670015ab691de16227701ddb5f38f147f9abc3761fcc88a58ba71155e`
- Needs: Java 17 or later (class file version 61) on the machine, since ELK
  0.12 is built for it. Without it elkjs lays out what it finishes in time,
  and a larger graph is not laid out.
- Run: `java -jar elk-server-0.4.0-all.jar --socket`, port from the
  `ELK_SERVER_PORT` environment variable. With `--end-with-stdin` it ends
  when its standard input closes: the platform holds the other end of a
  pipe there, so the server goes when the platform's process is gone,
  however that went. A wrapper named as the product's `javaPath` has to
  pass its standard input on to `java`: with the input closed from the
  start the server ends as it starts, and says so on its error stream.
  Talk to it only in the framed mode
  (`GZ10`, a 4-byte big-endian length, a gzip body, both ways): the plain JSON
  mode finds the end of a message by counting braces, and a brace inside an id
  hangs it.
- Licences: the server under the Eclipse Public License 2.0 only, not the
  platform's GPL secondary licence (its text in the jar at
  `META-INF/elk-server/LICENSE`, and in [`elk-server/LICENSE`](../../../../elk-server/LICENSE));
  the bundled ELK, EMF and Xtend libraries under the EPL-2.0 too, and Guava,
  Gson and their annotation libraries under the Apache License 2.0 (their
  notices are inside the jar).
- Libraries: the newest releases on 2026-12-15, held there (Guava
  33.8.0-jre, which ELK asks for by an open range, and Gson 2.15.0).
- Before: `elk-server-0.3.0-all.jar`, the same server on ELK 0.10.0 with
  Guava 33.7.2-jre and Gson 2.10, for elkjs 0.10.0. A new version, since it
  carries another ELK: a product names the new file when it takes this
  release, and `copyDialogramAssets` refuses the old name. Before that,
  `elk-server-0.2.0-all.jar`, on ELK 0.8.1, which laid some graphs out
  differently from elkjs 0.9.3 (node order, routes).
