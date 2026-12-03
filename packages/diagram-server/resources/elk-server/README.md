# ELK server

`elk-server-0.3.0-all.jar` is the Java ELK layout server the diagram server
uses for large graphs (`src/server/elk-server/`). A product ships it by
copying this file into its extension and naming it in its profile
(`elkServer: { jar: 'resources/elk-server/elk-server-0.3.0-all.jar' }`).

- What it is: TypeFox's elk-server (`io.typefox.elkserver`) with the
  gzip-framed socket mode added for ascpp-graph-sprotty (`af9cc65`), built as
  one fat jar from the source in [`elk-server/`](../../../../elk-server) at
  the repository root, recovered from the 0.2.0 jar.
- ELK: **0.10.0**, the release the platform's elkjs (pinned at 0.10.0) is
  built from, so the two engines lay a graph out alike;
  `test/elk-server-parity.test.ts` holds them to it. Raise elkjs and the
  jar's ELK together.
- SHA-256: `4e572d5d498c89842c81fa8718817b13d23b307963e37cdafaceb3b4985727ba`
- Needs: Java 17 or later (class file version 61) on the machine, since ELK
  0.10 is built for it. Without it elkjs lays out what it finishes in time,
  and a larger graph is not laid out.
- Run: `java -jar elk-server-0.3.0-all.jar --socket`, port from the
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
- Libraries: held to the versions the 0.3.0 jar was first built with (Guava
  33.7.2-jre, which ELK asks for by an open range). The jar was built again
  under the same version for `--end-with-stdin`, so that the products that
  name the file need no change: its server class and its `pom.xml` are the
  only entries that differ from the first build.
- Before: `elk-server-0.2.0-all.jar`, the same server on ELK 0.8.1, which
  laid some graphs out differently from elkjs 0.9.3 (node order, routes).
