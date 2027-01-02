# Changelog

All notable changes to Dialogram are documented here. Format based on
[Keep a Changelog](https://keepachangelog.com/); versions are the Dialogram
platform API version.

## [Unreleased]

### Changed

- **The Running agents panel can be shown again, and the palette is
  narrower.** The panel's own Hide emptied it, and nothing brought it
  back before the next run. A button in the palette's header, after
  Stop, and an entry of the diagram's context menu now show and hide it;
  Hide keeps its agents, and a new run shows it again. The panel's
  place, size and cards are unchanged. The palette's header is two rows
  in place of one, and the palette is as wide as its content needs
  (223 px where it was 383 px).

- **Pictures on nodes is a toggle in the palette's header.** A view
  option group of one on/off line can say `header: { icon }` and is then
  drawn as a toggle button in the palette's header in place of a
  section of its own. The pictures group does; its setting, its default
  and the choice a person made are the same.

- **The palette's header is ordered by category.** The first row is
  what a person does: the run (Run, Stop, the Running agents button) and
  the editing tools (Select, the box, the eraser, the check). The second
  is what a person sees: the toggles of what is drawn (the queues, the
  feedback highlight, a view option's header toggle) and the view (find,
  Fit, the grid, the export), so that the two rows' lines stand one
  above the other. The cluster names a product says keep
  their meaning: `run` and `tools` stand on the first row, `edges` and
  `view` on the second, a product's own before `view`.

- **A run the person starts takes the view.** A run chosen in the run
  history kept the diagram on it when the person started another run
  (Run, Resume on a notice, the stepper's resume, "Rerun from Here")
  whose own events the platform did not read, such as one that ended
  before its event stream was found, or a resume the runtime refused: the
  new run was not shown until it was picked. The choice is now released
  once there is a run: at the run's own `run.started`, or, where its
  stream never said its start, at the end of its process when the process
  made a run (an entry of the run log, or a new folder in the run root):
  the run driver tells the diagram `run.made` before anything of the end
  is drawn, the host and the diagram release the chosen run there as at
  `run.started`, and the run history says the run drawn. Where the
  platform can know no run (no run log and no run root), a process that
  started takes the view at its end. A process that made no run (a resume
  the runtime refused, a resume killed before it made its folder, a
  program that could not be run) releases nothing: every editor of the
  file keeps the run it showed before the press, since a run's own
  refreshes of an editor now ask for the run the editor keeps, as its
  other refreshes do (they asked for none, and the end of the process drew
  the latest run of the log). A process that could not
  be started is told as that, with the system's reason: `The run of
  <workflow> could not be started: its program could not be run
  (<reason>).`, or for a resume `The run in <run> could not be resumed: its
  program could not be run (<reason>).` A run that only appears in the run
  log, started elsewhere, takes no choice away.
- **A run ended by a signal is told by the signal.** A run or a resume
  whose process a signal ended, with no error in its record, was headlined
  `Run failed: exit code 1`, an exit code it never had. It is now `Run
  failed: ended by the signal <signal>` (or `Run failed in <node>: ...`)
  in the notice, the platform's end of the run and the chat's reply, and
  the fix's task says `the run was ended by the signal <signal>`. A run
  that exited with a code is told by its code, as before.

### Fixed

- **A drawing of an older text does not stay when a file is written again
  while it is being read.** The producer's answer (the hierarchy export and
  the plan) was kept under the files as they read after it was given. One
  written meanwhile, by the next edit or by a second save, was then drawn
  from the text before for as long as it stayed as it was, and each edit of
  a group was refused with "Wait for the new drawing", which did not come.
  An answer is now kept under the files it was made from: each reads the
  same before the producer is asked and after it has answered, and the
  answer says one version of each (`sourceRevisions`). Where one does not,
  the producer is asked again, three times in all at most; for a file that
  is written all the time the last answer is then shown, and not kept. A
  load asked while another waits for the same export gets that answer only
  where no file was written between them, and else one of its own.
- **A new node, port or type that is refused is refused in the producer's
  own words.** The message began with the name of the producer, what was
  tried and the code of the refusal, so that the reason was cut off on the
  one line a notification shows. It is the producer's sentence now, as a
  warning, as for every other edit; an agent is told which node or port it
  is of as well. Where the producer does not answer a question that a new
  node needs (its types, the names taken), its reason comes first too.

- **A route that moves by less than a pixel is drawn straight there.** A
  saved route can step by half a pixel where a port was rounded. The line
  was given a rounded corner at each side of the step, which was seen as a
  small kink. This is in every diagram; no other route is drawn otherwise.

- **A node stays in its frame where a picture comes in over it.** In a
  group, where a node that opens makes room (`make-room`), the picture a
  node receives moves the nodes under it down. The frame was drawn without
  room for them until the next drawing: they stood out of it. It is now
  drawn round them at once, in every group.

- **"Jump to a caller" shows after a cold open.** The callers of the
  workflow on screen are found after its first drawing where the server
  has not found them recently, and come back in a quiet redelivery, an
  update of the model. The canvas's buttons heard only a model that was
  set, so the button showed only where the search ended before the
  open's own model was sent (a view opened within seconds of the last
  search, or a short one), and stayed hidden otherwise, a nested view
  opened in place most of all. The update now tells them as the set does.
- **The callers' redelivery is sent only for the view still shown, its
  trail included.** It was held back for another workflow or file, but
  not for another place of the same workflow (a second instance of it in
  the same file): a person who stepped from one to the other before the
  callers were found got the view they left back, with its trail.
- **The banner and the card of a file that does not draw whole say where
  its fault is.** They said the producer's message alone ("Partial graph:
  SyntaxError: invalid syntax"); they now add its line as the producer
  gives it, and the file's name where the fault is in another file than
  the one shown ("SyntaxError: invalid syntax (line 5)", "... (a.py, line
  3)"), once: a message that already ends with its place, as a syntax
  error's own text does, is said as it is, and a line below 1 is not said.
  Their look is unchanged. The faults reach the Problems panel at
  their lines where the product sets `documentErrorsToProblems`.
- A diagram whose webview is loaded again shows the view it showed: the
  host holds which view each editor shows, and the reloaded client's
  first model request asks for that view (the file, the graph, the
  crumbs, the run). Inside a nested view the graph was the nested one
  while the breadcrumb named the top.
- A node that shows a picture no longer covers a sibling when a file
  with a layout record is opened again. A record keeps places and no
  sizes, and room was made only for a picture that grew in the
  session: a node whose ports say that it shows a picture has its room
  from its first drawing, and under a record written before that it
  lay over its neighbour. A view's record now keeps, with each write of
  its places, the room each picture node had in the drawing they were
  written for (`pictureRooms`, beside the places; an open writes nothing;
  the record stays version 1, and a build that does not know the field
  reads it as before and leaves it out of its own writes). At an open, a
  picture node whose room is larger than the record's, or that the
  record keeps none for (a record written before),
  grew: where it covers a sibling, the view is laid out again and saved,
  or, under make-room, what it covers moves aside by what the room grew.
  A picture node whose room is the record's did not grow, and a node the
  person put over it stays where they put it.
- **The step the person is on is kept across a redraw of the same run.**
  Any edit on the diagram (and a save, a refresh) draws the model again
  with a request that names no step, and the server drew the run's last
  step: the stepper went to the end of the run with no word. Such a
  request now draws the step the editor drew last, where the run is the
  one drawn then and its trace as long as it was; the last step of a new
  run, or of a trace that grew (a run going on).
- A diagram whose webview is loaded again in the same panel ("Developer:
  Reload Webviews", a webview process that restarts) is drawn again. It
  stayed on "Opening the diagram": the webview's endpoint told a webview
  which diagram it shows only at its first `ready`. The editor's endpoint
  now answers every later `ready` with the same identifier.
- A resume question says `chosen: true` where the person chose the step
  (the stepper's, "Rerun from Here"), the trace's last step included, and
  leaves it out for a resume where the run ended. A product could not
  tell the two apart on the last step, and went on where the run ended
  when the person had asked to run that step again.
- **The hierarchy button stays after an edit made on the diagram.** An
  edit the diagram writes to the file (Add to Diagram, the palette's create,
  any operation) changes the editor's text, and the preview of that text
  was loaded without the hierarchy's outline, which only a file on disk
  has: the hierarchy button left the diagram until a save or a refresh. A
  preview whose text is the file's own is now read from the hierarchy as a
  load from disk is; unsaved text is still drawn without an outline.

- **A first run killed before its line of the run log is drawn as its own
  run.** The run driver took the run log's latest run for a first run whose
  runtime was killed before it wrote its line, and the end of the process
  drew that older run. A first run's run is now the folder it made, where
  that folder can be its own and no other run's: the folder of the run id
  its command line gave, or, with no such id, the one folder that appeared
  in the run root during the run. The driver records it in the run root's
  `dialogram-run-stops.jsonl` as a run that was not stopped, so that the
  run history lists it, as failed, and the refresh draws it. Where another
  run made a folder in the same root meanwhile and the run gave no id,
  nothing is taken as its run and nothing is recorded, as before.

- **The step of the trace is kept across a navigation.** Going into a
  nested view, or back out by the breadcrumb, put the stepper on the run's
  last step: the reader was at step 1 and was shown another moment of the
  run with no word. Every way into a view of the same hierarchy now asks
  for the step on screen and names the run it is a step of
  (`queueTraceStepRun`), and carries the run the reader chose: a double
  click on a nested workflow, a crumb, a row of the outline, Go to Error,
  and a node's view (its synthesis, say). The view is drawn at that step
  where it shows that run, and at its last step where it shows another. A
  view with nothing at that step shows nothing. A picker that changes the
  root (another workflow of the file, a caller, an ancestor already in the
  trail included) asks for no step. A run
  that starts while the reader is at a step takes the view at every depth:
  its refreshes ask for no step, and each view shows the new run's last
  step. A nested workflow of another file opened as that file, in an
  editor of its own, shows that file's own runs: no step is kept there.
  With the trace hidden nothing changes.
- **The first opening of a view with no saved layout draws it laid out.**
  The first opening of a nested view loads it twice: the reader's load,
  and the server's own once it has found the view's callers. A load put
  its layout state into the session first and its model only at its end,
  after reading the run's records; the sizes the diagram measured for the
  model before it, arriving in between, marked the new state measured and
  laid out while the layout went to the model before it, and the new
  model went out with no place for any node: every node at the origin,
  the boundary ports behind a node, until Auto-Layout. A save of the
  layout during such a load marked the new model's layout as saved, so it
  was never laid out. A load now puts its layout state, its model and its
  root into the session in one step; a save is noted in the layout state
  of the model it saved; a first layout whose model a load replaced while
  it ran is neither saved nor sent; and the server's own load of a view
  not laid out yet is measured first, as the first opening is, and laid
  out. Such a load of a view already laid out (the run's agent-context
  refreshes) keeps the places the view shows where no layout file holds
  them (the profile keeps no record, or its write failed): it is not
  measured again, and its nodes do not go back to the origin. A view
  still shown on the layout of the workflow it is an instance of reads
  that layout again, as before.
- **A resume the runtime refuses is told as one.** Its process ended with
  an error and made no run, and the person was told `Run failed: exit
  code 1` with an offer to fix it. It is now `The run in <run> could not
  be resumed: <line>`, the runtime's last line of its error output made
  one line and cut as a product's line is, with Show Output alone. A
  resume was refused only when its process started, ended by itself (no
  signal) with an exit code other than 0, and made no run: no entry of the
  run log and no new folder in the run root since its start (a runtime
  writes its line at the run's end). A resume killed outright, or one that
  failed after it made its folder, is a failed run as before, resumed from
  the folder it made. Where the platform can know neither (no run log and
  no run root), a failed resume is told as any failed run. Every reader of
  a refused resume's end says the refusal and nothing of a fix or a
  resume: the chat's wait on the run (`The run of <workflow> was not
  resumed: ... The runtime made no run; its output is in the chat's Run
  tab. Ask the user to run the workflow again from its start.`), the
  chat's resume tool, which no longer resumes that run, and the platform's
  end of the run (`DiagramRunEnd.resumeRefused`). A first run that fails
  before it starts is told as before.
- **A nested workflow's output edges at a step of the trace.** A runtime
  may give a nested workflow's output port no queue of its own: the firing
  inside that makes a token puts it on the parent's queue.
  The trace then holds no queue for the nested workflow's edges
  into its output boundary, and at every step the diagram drew them with
  the run's final token, so at a step before the nested workflow had run
  its output edges were drawn as carried. At a step such an edge now shows
  what its parent's queues out of that port had been given by then, or
  nothing, and no queue size; where that port is in turn wired to the
  parent's own output boundary (the run's record of that edge says so),
  what the grandparent's queues had, and so on up to the run's root. The
  node list reads each row the same way. Where no way up is recorded (an
  output its parent reads nowhere), such an edge shows no token and no
  size at a step, and the run's final token at the run's last step. A
  trace that holds a queue for such an edge is read from it as before.
- **A run that left no record is shown as one.** A runtime can give up
  writing a run's record at a stop at once and write what the record would
  have said in the run's entry of its run log (`recordWritten: false`).
  The run history listed such a run as any other, and where its folder
  held no overlay the diagram with no run chosen drew the run before it as
  the latest. A run left no record where its last entry says so and its
  folder holds none, read by that one rule in the history, the diagram and
  the run's end. The history now adds `left no record` after its time. At
  a stopped run's end the output says `The stopped run left no record in
  <run>, only its line in the run log` in place of where its records are;
  at a failed run's end it adds `The failed run left no record in <run>,
  only its line in the run log.`, and the failure's headline, notice and
  fix task take the error of the run's entry in the run log in place of
  `exit code N`. The chat tool tells the model `It left no record, only its
  line in the run log; its folder is <run>` in place of `Its records are
  in <run>`. Where such a run is the latest of its folder, the diagram
  with no run chosen shows its overlay or none, never another run's in its
  place. The product is asked how it is resumed as for any run, with no
  trace `{ noStep: 'no-trace' }`, so that Resume is offered where the
  product says so. An entry without the field reads as before.
- **A run's latest entry showed another run's overlay.** With no run
  chosen, the diagram took whatever overlay a run's folder held, so a
  folder that held another run's showed that run as the latest. An overlay
  is now shown only for the run that names it.
- **A press that starts nothing says why.** A product's `cliRunArgs` or
  `cliResumeArgs` that threw, or a run process that could not be spawned,
  made the run command reject: Resume on a stopped run's notice and the
  chat's resume did nothing and said nothing. The run is not started, the
  person is told `The run in <run> could not be resumed: <why>` (or `could
  not be started`), the error's first line made one line, and the command
  answers that error.
- **A queue trace whose steps are not objects** (`{"steps":[null]}`, a
  number, a text, a list) made the resume's reading throw, at a stopped
  run's end too. It is a trace that cannot be read.
- **Two presses at once started two resumes of one run.** The notice's
  Resume and the run command pressed in the same moment (or any two
  presses) each passed the check for a run in progress, since a run was
  known only once its process had started, after the waits on the way
  (the plan, the resume's step, the CLI). A press now claims the run
  before its first wait; a second press starts nothing and is told `A
  workflow run is starting: wait for it, and stop it first if needed.`
- **A product's line keeps no escape sequence and no bidirectional
  control.** A terminal's escape sequence (CSI, OSC) goes whole, and the
  bidirectional marks, embeddings, overrides and isolates are spaces as
  the other controls are, in every answer of `cliResumeHow`.

### Added

- **A palette row can be in a category of the product's own.** A row of
  `entityPaletteItems` may say `group` (a `label`, and an `icon` for its
  header). Rows with one label are one category, after Entities and before
  Ports. A row that says none is an entity, as before.

- **A group's frame says what its producer writes of its title.** On a
  `group` scope of a graph document, each optional: `titled: true` shows
  the label as written and not in capitals; `titleStyle: 'code'` shows
  it as a line of code, in the editor's code font; `titleLead` is the
  first characters of the label, drawn in the colour the editor gives a
  keyword, and `titleKeywords` a list of more words of it drawn so, each
  where it stands whole; `note` is a few words at the right end of the
  band. A frame is made wide enough for both, up to a bound, past which
  they are cut and said whole on hover; that of a block of a source (below)
  grows for a title or a note that an edit gave it, whatever the edit was. `source` (`file`, `line`,
  `endLine`) is where the group is written, and "Go to Source" on the
  frame opens it; `meta` is what the producer says of it, as on a node:
  its `diagnostics` (`isErrored`, `errorMessage`) mark the frame, and
  its `actions` are offered on it. A group with none of them is drawn as
  before.

- **An edge can run through a group's border as one line.** With
  `edgesThrough: true` on a `group` scope, an edge that crosses its border
  has no dot there, and is highlighted whole under the pointer and when it
  is selected. It stays one line when a node in the group is moved, and a
  saved layout in which it ran past the border and back opens straight.
  Any other group keeps the dot where an edge crosses it, and its routes.

- **A group that is a block of a source reads as one.** A `group` scope
  that says any of `titleStyle: 'code'`, `titleLead`, `titleKeywords`,
  `note`, `editTitle`, `edits`, `accepts`, `inactive` or `edgesThrough`,
  and every group in it: under the pointer, or selected, its own border is
  highlighted and not those of the groups in it; and where it holds two
  groups or more and nothing else, one under another, these have one
  left line and one width. With `column: true` its parts never lie over
  each other: one that grows, or is opened from a layout where it had
  less room, moves those under it down, and none is dragged, or moved
  by the arrow keys, over the next. A group of this kind that grows, by
  an edit or by a drag, also moves aside what it would lie over: a
  node, another group, a port of the diagram. An edge between two nodes
  of such a group stays in its frame and off its title, and is drawn
  over the frame's body, so that a click reaches it in a diagram just
  opened too; and no edge runs through such a group it has no end in,
  where there is a way round. Any other group, a column too, is
  highlighted, laid out, opened, dragged in and routed as before.

- **The undo of an edit gives the drawing back, not only the source.** In
  a diagram with groups that take nodes, whose title can be edited or that
  offer `edits`, an edit that makes a group grow changes places, sizes and
  routes that are not in the source. The undo now puts them back as they
  were drawn before the edit, and the redo as they were drawn after it,
  however often, and neither moves anything aside once more. Any other
  diagram is undone as before.

- **A node can have the name of another in another group.** A new node is
  refused for a name the diagram has already, before the producer is
  asked. In a group that takes nodes the producer now decides, and its
  refusal is shown. Each of two nodes of one name keeps its own place,
  whichever of them the document lists first.

- **A node can say a few words about itself.** `note` on a node of a graph
  document, a port of the diagram too: a text, such as what the producer
  could not draw of it. It is said on the node's hover, after its state in
  a run if it has one, and as the row Note of its panel's Basic Info. A
  node with no `note` is drawn as before.

- **The title of a group's frame can be edited.** A `group` scope with
  `editTitle`, the text an edit starts from, has the word "edit" at the
  right end of its band, after the note. A click on it, or a double-click
  on the title, asks for the new text in the prompt a node is renamed in,
  which says `editTitlePrompt` where the scope has one and "Edit Title"
  otherwise, and sends the producer `updateScope` with `workflow`, `scope` (the
  scope's id) and `title`. A refusal is shown as a refused rename is, and
  the edit is undone as any other. A frame that says no `editTitle`, and
  any frame of a read-only view, offers nothing.

- **The title of a frame is edited in the property panel too.** Where a
  frame says `editTitle`, its panel has a field with that text, which
  grows with it. It sends the edit that the word "edit" on the frame does.
  A row of `infoRows` with `editsTitle: true` names the field and has it
  in its place, and is its `value` in a read-only view; with no such row
  the field is named "Title". Enter, or leaving the field, writes it, and
  Escape puts the old text back. Text that is refused stays in the field,
  and text that is typed while the diagram is drawn again is written for
  the frame it was typed for, at once where the new drawing has that frame
  with its title, also under another id. Where it cannot be told which
  frame it is now, nothing is written, and the panel keeps the text until
  something else is selected. Any other frame, and any node, has the panel
  it had.

- **A group's frame can offer its producer's own edits.** A `group` scope
  lists in `edits` what can be done to it now, such as a part to add to a
  block: each an `id`, the producer's own word, which is never read, a
  `label`, and `ask` where a text is needed first. The frame's context
  menu has an entry for each, in that order, after the rest and apart from
  it. An entry with an `ask` first asks for the text, with that as the
  prompt; with no answer nothing is done. The producer is sent `editScope`
  with `workflow`, `scope` (the scope's id), `edit` (the `id`) and, where a
  text was asked, `title`. It answers as to `createScope`: a group it made
  (`diagnostic.scope`) is drawn in its turn among the parts of a `column`,
  and the others keep what they hold, under the ids of
  `diagnostic.renamedScopes`. A refusal and a warning are shown as those
  of any edit, and the edit is one undo. An entry with no `id` or no
  `label` is left out. A scope with no `edits`, and any frame of a
  read-only view, has the menu it had.

- **A palette entry can make a group.** A product's profile names it in
  `createScopeVariants`: the arg that marks its row of
  `entityPaletteItems`, the `kind`, which is the product's word and is
  sent as it is, and the one question asked, its `prompt` and
  `placeHolder`. The producer is sent `createScope` with `workflow`,
  `kind`, `title` (the answer) and, where the click was in a group that
  takes nodes, `scope` (that group's id). The group is drawn where the
  click was: the producer's answer names it (`diagnostic.scope`), and no
  other group is given its place, nor it the place of another whose id it
  has taken. Test for `scopes` in `createNodeFeatures` before declaring
  one: an older platform would make a node.

- **A producer can say which groups its edit gave other ids.** One that
  numbers its groups by their order in the source gives others new ids
  when it writes one before them. It says so in its answer to any edit,
  in `diagnostic.renamedScopes`: an object of each id that changed, a
  part's too, to its new one (`{"block:2": "block:3"}`). Each group then
  keeps its place, and the edges at its frame their routes, in the view
  shown and in the saved layout, and so at the edit's undo and redo.
  Where the source does not build right after the edit, this waits for
  the next document that does. Without it, and where the source is
  edited as a text, a group is known by its title and by what it holds:
  put in another order, taken out or put in, none of the others moves.
  One put back is where it was if its id is its own; where the groups
  are numbered it may be put beside the others, as a new one is.

- **What has a place keeps it in a diagram whose groups are edited.** A
  saved layout without a place for some node has the whole diagram laid
  out again. Where the producer says of a group that it takes nodes or
  that its title is edited, it no longer does: a group taken out of the
  text and put back, a line that does not parse until the next key, a
  node made in a group that is drawn twice leave everything where it is,
  and what has no place is put beside its neighbours, in its own group.

- **A node is made in the group the click was in.** A `group` scope with
  `accepts: true` takes nodes. A node made from the palette with the click
  in one sends `createNode` with `scope`, the group's id, beside what it
  sends today; an inactive group takes the click too. Such a group without
  a saved place, as one just made, goes round its members and no longer
  has the whole diagram laid out again. A group that says no `accepts` is
  read as before, and a click of the palette in it makes nothing, as
  before. The group the pointer is in decides, up to its edge, and the
  copy of a node made by Duplicate is sent with the `scope` of that node.

- **A product can say why a click of the palette made nothing.** It binds
  a `CreationRefusalContribution` (`@dialogram/diagram-client`), which is
  given the element that does not take what the tool makes and returns
  one line, or nothing. The line is shown as the client's other notices
  are. With none, nothing is shown, as before.

- **The property panel of a group's frame has the rows of a frame.** A
  frame that is not a node opened in place has no Type, no Annotations and
  no Definition Parameters. Its Name is its title and not its id, and is
  left out where a product gives rows of its own. The frame of a node
  opened in place has what it had.

- **A node is dragged into such a group, out of it, or to another one.**
  The producer is sent `moveNode` with `workflow`, `name`, what tells
  the node from another of its name (below) and `scope`, the group it
  goes to, absent for the diagram itself. It goes to the group the
  pointer is in, as a click of the palette does, and that group's frame
  is highlighted while the node is dragged over it. Dropped on a frame
  that takes nothing, it goes back. The diagram does not move the node
  by itself: what the producer writes is drawn next, and a refused move
  puts the node back. Its new place is saved with the move and both are
  one undo. The arrow keys do not take a node out of its group, and a
  group without `accepts` holds its members as before. An open node, a
  port of the diagram and a group are not moved this way.

- **An edit says which node it is of.** In a document with a group that
  says `accepts`, `editTitle` or `edits`, each edit of a node the producer
  is sent (`deleteNode`, `renameNode`, `updateNodeParameter`, `moveNode`)
  has, beside the name: `nodeId`, the node's `id` in the document; `nodeScope`,
  the id of the group it is in, absent for none; and `nodeSource`, its
  `meta.source` as the document says it. Two nodes of one name in two
  groups are told apart by them. The three are of one version of the
  source: where an edit of the diagram's own has written the file since it
  was drawn, `nodeScope` is followed and `nodeSource` is left out, and the
  producer finds the node by its group and its name. So several nodes
  deleted, cut or moved at once all go; they are asked for from the top of
  the file, since of two nodes of one name a producer may draw the upper by
  a name that its line alone finds. A producer that writes `accepts`,
  `editTitle` or `edits` has to take the three; any other is sent what it
  is sent today.

- **An edit is made on the version of the source its drawing shows, or
  refused.** A producer may number its groups from the top of the file, and
  where the text had just changed, an edit of the drawing of a moment before
  was made on another group. A graph document, or a sidecar's payload, can
  now say in its `meta` which version of each file it is drawn from:
  `sourceRevisions`, an object of each file's absolute path to a word of the
  producer's, which is only ever compared. Each request with a `scope` or a
  `nodeScope` then has `expectedRevision`, the word of the file it is for, in
  the drawing the person began the edit on: before its prompt was shown, or
  the context menu it was chosen from. The producer refuses, in its own
  words, one whose file has changed since, with the code
  `concurrent_source_modification`. An edit begun before the diagram's own
  last edit is drawn is not refused for it: it goes on from the `revision`
  of that edit's answer, with the ids of its `renamedScopes` followed, and
  so from an undo and a redo; where that is refused it is sent once more as
  it was begun, since the text may have been put back by hand. Where its
  group is gone it is sent as it was begun alone, for the producer to
  refuse; where the diagram was drawn again and what the edit names is not
  found in the new drawing, or does not offer the edit there, the diagram
  says so itself. The ids are followed
  in the workflow they are of, and in no other of the same file. What the
  property panel sends is of the drawing the panel was filled from. In a
  diagram whose groups are edited a request that names no group has the word
  too, and is sent again without it where that is refused. A producer that
  says no `sourceRevisions` is sent what it is sent today.

- **An edit begun in one workflow is not made in another.** An operation now
  says the view it was begun in (`begunIn`), for every producer. Where the
  editor shows another workflow by the time it is made, nothing is written,
  and the diagram says: "This edit was not made: the editor shows another
  diagram now." A product that binds a model source of its own, or a registry
  of the context menu's entries, keeps it; a model source that is to say what
  its edits were begun on extends `WorkflowModelSource`, and a registry
  `WorkflowContextMenuProviderRegistry`, both of
  `@dialogram/diagram-client/edits-begun`.

- **What takes no part in what runs is drawn dimmed.** `inactive: true`
  on a group scope, a node or an edge of a graph document: the element is
  dimmed, a frame's border and an edge's line are dashed. What an
  inactive group holds is inactive at any depth, and so is an edge with
  an end there. It is selected, and its source opened, as anything else
  drawn, and it is left out of what is about a run: the marks and states
  of a run, the tokens on its edges, the counts of a past run, the list
  of nodes, "Rerun from Here", the inputs a run is asked, the units a
  past run answers for.

- **The sidecar's payload gives a scope with every field it has.** A scope
  was copied field by field on the way to the graph document, so a field
  the copy did not name was lost there and kept in a document read as it
  is (`rank` and `column` were). Each field of a scope now reaches the
  document, a known one of the wrong type is dropped as before, and the
  platform's own are never taken from a producer. `location` and
  `metadata` are read as `source` and `meta`, as on a node. The
  diagnostics of a group are in the Problems panel, at its line, and in
  the verdict an agent reads.

- A product is asked before a run starts (a sidecar profile's
  `beforeRun`): once for each run, at every door (the header's Run, the
  chat's run tool, a resume, the stepper's run again, a product's own
  run), after the inputs and the resume's step are settled and before
  anything is started. The question says the file, the workflow, the
  resume, the arguments of the run as it will be started, which door
  asked (`door`) and the arguments that start the same run again
  (`again`). The answer is go, go with arguments of the product's before
  the person's own, or stop with a sentence: a stopped run starts no
  process and makes no folder, is no failed run, and its sentence is said
  in the output and told to the chat's run tool. A product that throws,
  or answers neither, is said in the output and the run starts as asked.
  An argument of the product's that names a flag the run's line already
  has (its folder, its id) is refused and the run does not start, since
  the run would be written where nothing reads it. There is no bound on
  the answer, since a person may be answering a dialog, and the wait is
  the person's to end: Stop, closing the diagram that asked or closing
  the window ends it, the run is not started, the question's `signal` is
  aborted and a later answer is not read. The wait is one file's: a run
  of another file is not held by it, and a second run of the same file
  is told to answer or press Stop. The chat's run tool counts its wait
  from its call.
- A profile says what an "open" of a file opens in its place
  (`DiagramProfile.openTargetOf`, a sidecar profile's `openTargetOf`): a
  viewer's, an edge's or a node's open asks it once with the target's
  URI and opens the file it answers, or the target as it is where it
  answers nothing, throws, rejects, answers anything but a `file:` URI,
  or has not answered within three seconds. A product whose token stands
  for something inside it (a folder opened as the one report it holds)
  gives its rule there. Not asked for an `openWith`, a `command`, a
  `diff` or a reveal.
- A finished run's summary in the chat lists what the run's record
  (`run.wf-run.json`) says it gave: each output port's values that are a
  file or a folder that is there, with the port's name, a folder by the
  open rule (the file it names, else the folder with a `/`); then the
  files at the top of the run's folder the record did not name, as
  before (the file the runtime writes for a value that is no file, a
  number or a text). It listed those files alone, which left out a
  folder output the runtime keeps where its task made it, under `work`.
  It says "made no output" only where both are empty. It lists five
  values of a port and thirty entries in all, each cut said as "and N
  more", asks the open rule only of the folders it lists, and says a
  path's control characters escaped, so that no name makes a line of
  its own.
- A view the file no longer has (a workflow nested in place removed from
  the file since it was asked: an edit while it is shown, or the record
  of a reloaded editor) is drawn as the root's view, its trail cut to the
  root, where the root's hierarchy elaborated whole, and said once in the
  document's `errors` as a notice (`info`, code `view_gone`: which view
  is gone from which file, and that the top is shown). It
  showed a static drawing of another workflow under the old trail, and
  "CLI plan failed" at the top.
- A placement can pass arguments to the producer's create: a create
  operation's `nodeArg:<name>` arguments (`NODE_ARG_PREFIX`, each a
  string) are given to the producer as `<name>`, what a catalog's row
  knows of its definition that the type's name alone does not say.
  They are passed only where the placement names a flag of the
  producer's capabilities (`nodeArgsFeature`) and the producer declares
  it; with none named, none are passed, so an older producer is asked as
  before. A placed argument never takes a name the create handler or its
  picked arguments use (`CREATE_NODE_OWN_ARGUMENTS`): it is dropped
  (`nodeArgsOf`).
- **Add to Diagram on a catalog's rows.** A provider may give a definition
  a placement (`DefinitionItem.place`, a palette row's element type and
  arguments) and refuse one (`canPlace`, with a reason); both are optional,
  and `contract` stays 1. A product that names its diagram editor and the
  profile's new `commands.placeDefinition` to its catalog
  (`DefinitionCatalogOptions.placement`) gets the command `addToDiagram`
  on the rows (context value `definition.placeable`), which puts the
  definition on the diagram editor in front by its palette's create
  operation, at a free place in sight; the product's create handler writes
  it, asks what it must and offers undo, and takes the instance name it
  would offer without asking. A row that is no definition, no diagram in
  front, a diagram not drawn yet, a read-only view, the provider's
  refusal, an answer of `canPlace` that is not one, a `canPlace` that does
  not answer within 5 seconds, and a view that changed between the check
  and the placement are each said in a notice of one line. See the
  proposal's "Add to Diagram, as built".

- **How a run is resumed, from the product.** The platform decided what
  to say of a resume (the offer on a stopped run's notice, the run's end
  line, the chat's question and replies, the fix's task, `Resuming <run>
  at step N`) from the run's queue trace alone. So it offered a resume
  "from where it stopped" for a run the product's tool resumes from an
  earlier point, named a step the tool was not given, offered Resume for a
  run the tool refuses, and offered none for a run stopped or failed in
  its first firings (no trace, a trace with no step, or one that cannot be
  read), which the tool could resume. A sidecar profile now takes
  `cliResumeHow(runDir, question)`, beside `cliResumeArgs`, asked
  wherever a resume is offered or said: a stopped run's end, a failed
  run's end, the chat's resume of a failed run (its question and its
  reply), and each press (Resume, the chat's resume, the stepper's resume,
  "Rerun from Here"). It is given what the platform read of the trace
  (`ResumeQuestion`): the step it would resume at, or why the trace gives
  none (`NoStepReason`: `no-trace`, `no-step`, or `unreadable`, which may
  hold steps). It answers one of four (`ResumeAnswer`), each with one line
  for the person: `at-step` with a step no later than the one asked about
  (`from where it stopped` at the trace's last step, `at step N` at an
  earlier one); `from-start` (`from its start`, no replay promised);
  `by-tool`, as the product's tool resumes it, with no step named (the
  platform says only that the run can be resumed, and `Resuming <run>`,
  and the product's line says how); and `none`, not at all (no Resume
  offered anywhere, nothing promised, and a resume asked for by a step or
  a node is refused with the product's line). `cliResumeArgs` is then
  given the way answered as a third argument, and its step (0 for
  `from-start`, the trace's step for `by-tool`). The product's line is
  written once below the platform's line at a stopped run's end and at
  the press, and carried by the chat's replies and the fix's task. The
  answer at the press is the one done: where it is not the one offered,
  the output says so below the `Resuming` line, and an answer of none
  there starts nothing and tells the person `The run in <run> can no
  longer be resumed.` with the product's line. Nothing, a throw in the
  call or in any read of the answer, a promise (its rejection handled), a
  way it does not know, a step past the one asked about, or a line that is
  not text is the platform's own rule, as without the field: at the step
  the trace gives, and no resume for a run whose trace gives none. A
  product without the field is as before at every place, and
  `cliResumeArgs` is given its two arguments. The chat's resume checks the
  run can be resumed before it asks the person, and its reply says the
  resume done at the press once the resume's process started, or that it
  did not start. Where the resume done is not the one offered, the output
  says so and where it was offered (`When the run ended, Resume was
  offered ...`, or `The chat's question offered the resume ...`), only
  where one of the two is a product's answer: a product without the field
  is as before. A resume asked at a step (the stepper's, "Rerun from
  Here") that the answer does not do at that step is said by the platform
  (`Step N was asked for; the runtime resumes the run <at step M | from
  its start | its own way, with no step named>.`). The product's line is
  shown to a model as well as to the person: in the chat tool's replies,
  the chat's question, a refused resume's error and the fix's task it is
  given as `What the runtime says of the resume: <line>`. For `by-tool`
  the step `cliResumeArgs` is given is no resume point, and a product that
  adds `cliResumeHow` reads `resume`; one without the field is given its
  two arguments. The line is
  written as one line: each line break and other control character is a
  space, and a line longer than 500 characters is cut there and ends in
  `…`.
- **Parameters a person sees and cannot edit.** A product can give, for a
  node, parameters the property panel shows and does not let a person edit,
  each with the reason (where to change it instead): a function of the
  node's metadata, `readOnlyParameters` on the sidecar profile's input (and
  on `storageOptions`, the server's runtime options), giving
  `ReadOnlyParameter` entries (`name`, `value`, `type`, `reason`, in
  `@dialogram/shared`). They travel on the node's own argument
  (`WorkflowDiagramMetadata.READ_ONLY_PARAMETERS`), apart from the
  parameters a paste and an edit write back, and the panel lists them in the
  node's Instance Parameters after the editable ones: name, type, the value
  as text and the reason under it, with no field and no button. A node with
  only such parameters gets the section too. The section's title gives the
  editable count as before (`(1/2)`) and its header the read-only one
  beside it (`2 read-only`). A name shown
  read-only is not editable in the panel: no field is drawn for it even where
  the node also gives it as a parameter, and it is not offered to add; a
  name given twice is shown once, as its first entry gives it. A value that
  is not text is shown as JSON, and one that cannot be (a cycle) as a line
  saying so. A long value scrolls inside its row and is then a region the
  keyboard reaches, whose Ctrl+A selects the value only; a row is a group
  labelled read-only for a screen reader. The function is synchronous and
  is given a copy of the node's metadata (a `structuredClone`, about 0.2 s
  for 10,000 nodes, paid only by a product that sets the option): a function
  that throws, or gives an entry that throws when read, leaves that node
  without them and the graph drawn, said in one line for the graph; a
  Promise returned gives nothing, said once. A Dialogram older than this
  ignores the option.
- **Pictures in nodes.** A product can have the nodes of some families show
  a picture in their body (`storageOptions.nodePictures`, shared
  `NodePictureSpec`): a file the node's definition names (`from:
  'argument'`), or the file named by the token the last run left on an edge
  into the node, at the step the stepper shows (`from: 'inputs'`). A
  producer can also ask for one node's picture, or refuse it, in
  `meta.picture`. The families are the client's where the profile gives
  them, as the node list reads them. A path a definition names takes a room
  only when it is a picture or a video, by its bytes, or by its extension
  while the file is missing; a folder, a URL or a file of other bytes leaves
  the node as it was. A relative path is read from the folder the product
  gives (`storageOptions.nodePictureBase`, shared `NodePictureBase`, a
  function of the file shown and, for a run's token, of the run's folder),
  or from the folder of the file shown; the toolkit's profile gives the run
  root of the file, and for a token the folder the run ran in as its record
  says it. A node of an `inputs` family whose port types say no picture is
  drawn as a normal node until a picture reaches its inputs at the run or
  step shown, then grows once and keeps its room for as long as the editor
  is open (`growOnFirstPicture: false` turns that off). The port types
  are read with each port's extension, where the producer gives it apart
  from the type (`"type": "File", "ext": ".png"`), without case and with or
  without its leading dot (`.PNG`, `png`), so that such a node has its
  room from the first drawing. Such a node grows to hold the picture, never past `k`
  normal node widths (140 pixels) on either side, `k` 2 by default and 1.5
  to 3 as the product sets it (`scale`, clamped); the picture keeps its
  aspect and is never scaled up. The picture sits in the middle of the
  body, between the column of the inputs' names at its left and the
  outputs' at its right, and each side's ports are centred on its height,
  so an edge to a lone port arrives at the picture's mid-height; a column
  takes at most a quarter of the cap across, and a longer name is cut and
  said whole in its title. A node whose picture comes from an input
  typed as a picture keeps a square room of that size from the first drawing, so that it does
  not move during a run. A node whose definition names a file is sized by
  that file at each drawing; while the file is missing it has the square
  room, and it keeps that room for as long as the editor is open, so that a
  run writing the file moves nothing then, but a file there that changes
  its aspect resizes the node, over its neighbours in a saved layout. PNG,
  JPEG, WebP and GIF are drawn (a GIF at its first frame, marked as one);
  any file of the ISO media container (an `ftyp` box: MP4 and QuickTime,
  but also AVIF and HEIC still pictures) or of WebM shows a video's
  placeholder with its name; a file that is missing, too large (50 MiB, or
  8192 pixels a side), or not one of those four by its first bytes (an SVG
  included) shows why, and so does a node before the run reaches it. The
  host hands the webview the bytes of a file only when the server published
  it for that webview's model, and in a workspace that is not trusted only
  a file inside the workspace's folders, links followed; it never fetches a
  URL, and the server does not look at a network path (a Windows share, or
  a `file:` URI with a host) unless it is on the share the diagram's own
  file is on. The host reads two files at a time at most, each through one
  open handle and never past its size, and each webview asks for two at a
  time and keeps at most 200 copies and 64 MiB of them. The webview
  draws a small copy of the picture as a `data:` image, so its resource
  roots and content security policy are unchanged and an SVG or PNG export
  carries the pictures. A view option, Pictures on nodes, turns them off for
  a file, and the nodes go back to their normal size. A product that says
  nothing is drawn as before; a Dialogram older than this ignores
  `nodePictures`.
- **A tree of the workspace's definitions.** A product can show, in a view
  of its own, the definitions its workspace holds (what a diagram makes
  nodes of), grouped by kind in the order the product gives, or by project
  and then kind, with a Problems group for the files it could not read
  (`registerDefinitionCatalog`, from the new light entry
  `@dialogram/extension-core/catalog`, which loads nothing of GLSP). The
  product supplies a provider (`DefinitionCatalogProvider`, contract 1, in
  `@dialogram/shared/definition-catalog`): its kinds, how to find its
  projects, the files that mark one, how to index one, whole or only the
  files that changed, and the globs to watch. The platform draws the tree,
  watches the globs, the markers and the folders (a folder deleted, moved or
  created is the files under it) in every workspace folder, indexes a burst
  of changes as one request a quarter of a second after it starts, runs one
  index of a project at a time and indexes the changes that came meanwhile
  after it, stops waiting for a provider at an abort or after a minute,
  keeps a project's last index when the provider fails and lists the failure
  (after a failed index of the whole project, the next is whole), lists a
  second definition of one id as a problem, filters, opens a definition at
  its line, gives each row a label for screen readers, draws again only the
  groups whose rows changed, starts a group of more than 200 definitions
  collapsed, and sets context keys for the view's welcome content and menus
  (`<view>.state`, `<view>.hasDefinitions`, `<view>.groupBy`,
  `<view>.filtered`). In a workspace that is not trusted it calls nothing of
  the provider, unless the provider says it reads the files as text only
  (`readsUntrusted`), and the view says why it is empty. A provider written
  for another contract does not compile, and at run time the view says it
  cannot show it. Adding a definition to the open diagram is the next step
  (`docs/proposals/definition-catalog.md`).
- **A product's own icons in the tree of definitions.** A kind of the
  catalog may give the product's own drawing, as two image files, one for
  light themes and one for dark ones (`DefinitionKind.icon`, `{ light,
  dark }` by URI), beside or instead of a codicon; with both, the files are
  shown, and the codicon in a high-contrast theme. A definition may give an
  icon of its own the same way (`DefinitionItem.icon`, `codicon`), for a
  variant of its kind: it replaces the kind's on its row, and the group
  keeps the kind's. A codicon of a kind or a definition is drawn in the
  plain colour of icons, as a product's palette draws it, not in the tint
  VS Code gives a `symbol-*` codicon. An icon's files are drawn only when
  both are under the extension's own folder (`context.extensionUri`, with
  `.` and `..` resolved): an `https:` URL, a `data:` URI or a file
  elsewhere is read as no files, and the codicon is shown, so that no
  value read from the workspace can have VS Code fetch an image. The
  contract stays 1: the members are optional.
- **A refresh that asks for the file to be read again.** The refresh
  command takes `reload: true` (`{ sourceUri, reload: true }`), and the
  model source is told so (`ModelSourceOptions.reload`): one value on the
  requests of that refresh, one per editor it asks, and a new value for
  each such refresh. The value travels in the request's id
  (`RELOAD_REQUEST_ID_PREFIX`, `reloadOfRequestId`), so `requestOptions`
  are as they were. A newer request the reader waits on that replaces one
  carrying the value before that one's load has answered is handed it in
  its place, so a reload is not lost to a save or a navigation that came in
  the same moment; a navigation in place to another file then has that
  file read again once, which does no harm. No other request is handed it,
  the platform's own refreshes among them (a save, a change on disk, a live
  preview, a view option marked `reload`, a run's overlay, an open, the
  diagram's own requests, the refresh the server makes once it has found a
  graph's callers). A load given it that answers, or fails by throwing,
  uses it up; one abandoned while it worked passes it on, so a product can
  be handed the same value twice and counts it read once a load given it
  has read the file. A product that keeps what it read between refreshes can
  then read again on a reload alone; since a command is not told who ran
  it, the product's reader-facing reload is a command of its own that
  passes `reload: true`. Without `reload` the command sends what it sent
  before, under the same request id, and no existing call's behaviour
  changes.
- **Icons of the folders a product names, in the tree of definitions.**
  `registerDefinitionCatalog` takes `iconFolders`, more folders an icon's
  files may be under beside the extension's own: the folder of another
  installed extension that contributes a kind, whose drawing the product
  passes on. Each is held to the rule of the extension's own folder, and
  the list is read once, at registration. A product names no folder of the
  workspace, nor one it took from a file of the workspace. Without the
  option nothing changes.
- **The warnings of an edit written.** A producer may answer an edit it
  wrote with warnings (`diagnostic.warnings`, each a `message` and a
  `code`): the edit stands, and the person is told them once, in one
  notification in the producer's words (`Written, with a warning: …`),
  whichever handler asked for the edit. A producer that gives no warnings
  is asked, and answered, exactly as before. The transport's result carries
  them (`SidecarOpResult.warnings`).
- **The outcome of an edit reaches the panel that asked for it.** An
  annotation editor that sets `readsEditOutcome` gets the outcome of its
  card's Save: written with its warnings, or refused with the producer's
  code and message, or not answered by a producer that timed out or ended
  (`EditOutcome`, `unanswered`). It hears it while the card is drawn
  (`onEditOutcome`), so a refusal finds the fields as they were typed, and
  again when the card is drawn after it arrived (`editOutcome`), until the
  card's next Save, another element shown, or the edit written undone. The
  Save carries an `outcomeId`; the server answers it with an
  `EditOutcomeAction` (`dialogram.editOutcome`), and the panel answers
  whether a card the person can see took it (`EditOutcomeReceiptAction`).
  The server shows the notification it would have shown without the id
  unless that answer says the card showed it, within five seconds
  (`EditOutcomeReceipts`). An outcome is never lost to another element
  shown, a collapsed panel or a closed tab: the card says it, or the
  notification does when no card the person can see takes it. In three
  cases both do: the element shown again after the notification (the card
  says the outcome it kept), the panel collapsed or the page hidden when the
  answer comes (the card says it on reopening), and an answer from the
  panel later than five seconds. An editor that does not set it sends, and
  is told, what it was before.
- **Buttons on the lines of a fact.** A producer's fact may list its
  value's lines (`lines`, `[{ text, edits? }]`), each edit a button beside
  its line: a codicon `icon`, a `title`, and an `edit` handed back to the
  producer as written. The property panel shows such a fact's lines in
  place of its value, with the buttons in a column per icon, on a node, a
  state, a transition and the view itself. A press has the producer make
  the edit (`viewEdit`: `edit` and the args that name the view), undone as
  one step under the button's title. An edit the element's lines do not
  offer is not sent, nor a second press before the model is read back from
  what the producer wrote (a double click). A producer that answers `needs_confirmation` has the
  person asked first, in a modal with its message and `details.confirm` as
  the button; once they agree the edit is sent again with `confirmed`, the
  `details` sent back, and asked again if the producer answers so again.
  A platform or producer that does not know `lines` shows the value as
  before. The StreamBlocks actor view uses it for up and down on each line
  of a state's "Tries, in order".
- **Two more flow symbols**, which makes 47 kinds. A product that names
  neither draws as before, and no drawing of the 45 kinds changes.
  - `view-queue`, in the storage family: a queue its readers take from by
    request. The token written comes in on the input edge. Each reader's
    take request, then the ask of the view, come in on the side and end in
    a dot. The view leaves on the side through a ring, under an eye at the
    head of the queue. Each reader's tokens and the acknowledgment of its
    take leave side by side on the output edge. The readers and the view
    follow from the counts: `r` readers and a view (`v`, 0 or 1) make
    `1 + r + v` operands and `2r + v` results, and other counts get no
    spec. `slots` draws a cell a slot, three cells and the count past four,
    and a dashed queue for 0, a view of the channel alone.
  - `state-store`, in the memory family: the state of a unit, a square
    register with its clock's notch. Each read port is an ask that comes in
    on the side and ends in a dot, with its answer leaving beside it
    through a ring. The write channels come in on the input edge and the
    acknowledgment of each write port leaves on the output edge. `group`
    is the number of read ports, the first operands, and the store gets no
    spec without it or when the counts do not fit: as many write channels
    as write ports or more, and none only when there is no write port.
    `slots` is the number of fields, drawn in the register when there are
    several.
  - `FlowDepiction.slots` is a state store's fields too, and
    `FlowDepiction.group` the read ports of a state store.

- **Tables** (`DiagramTables`): lists of what a diagram is about, in a panel
  along the bottom of the canvas, with a button in the floating stack under
  the chat's and the key `T`. The product says what the rows are; the
  platform has the tabs, the order by a column, the filter, the keys, the
  export to CSV (`dialogram.table.extracted`, saved by
  `answerDiagramExport`), and draws only the rows in view. A row picked is
  told to the product, and the product marks the row of what is selected. A
  product that binds none has no button and sees no change.
- **A diagram surface says something of the whole it draws**
  (`DiagramSurface.overview`, `context.overviewChanged`): sections in the
  property panel while nothing is selected, with links that come back to
  `followLink`.
- **A diagram surface can draw under the palette**
  (`context.freeArea({ underPalette: true })`), and is told what the palette
  covers (`context.paletteArea`).
- **The keys move a surface's own view** (`DiagramSurface.ownView`): an arrow
  calls its `pan`, + and - its new `zoom`, and Center (the command, Ctrl+0)
  its new `center`, which shows what is selected. They did nothing before.
  They answer whatever the graph has selected, which such a view does not
  show, and Shift makes an arrow's step 4 px. A Center of the whole drawing
  calls `fit`. Both members are optional; without them + and -, and Center,
  still do nothing there.

- **A diagram surface can have a view of its own**
  (`DiagramSurface.ownView`), for a drawing the one viewport cannot show: two
  axes that zoom apart, several panes. It is handed the wheel, the drag of
  the canvas and every Fit (the palette's, the command's, `context.fit` and
  the first view), and the platform's viewport stays at 0, 0 and zoom 1,
  whatever asks to move it.
- **A diagram surface can take the pointer** (`press`, `drag`, `release`,
  `hover`). A press it takes does not pan: the drag is its own, outside the
  canvas too, and is released exactly once, as cancelled after Escape, when
  the window loses the focus and when the diagram goes away.
- **The rows of a surface's selection can be edited** in the property panel
  (`SurfaceRow.edit`, `DiagramSurface.commitField`), in the fields a node has.
  What is typed is kept while the surface reports its selection again, is
  committed to the things it was typed for when others are selected, and a
  value the surface refuses has its reason under it.
- **The palette's search box finds on a surface too** (`DiagramSurface.find`,
  `showFound`): its hits are listed after the graph's nodes.
- **A product says what its run is called** (`clientBehavior.run`). `start`
  and `stop` are the tooltip and the accessible name of the Run and Stop
  icons of the palette's header, as plain text; unset, empty or not a
  string, they say "Run workflow" and "Stop workflow run" as before.
  `edgeToggle: false` leaves out the eye that hides what a run put on the
  edges, for a product whose runs put nothing there. What a run does put
  there is then always shown, also to a reader who hid it while there was
  an eye. None of it offers a run: without a run driver there is no Run,
  Stop or eye, as before. Optional and additive: the API stays at 0.9.0.

- **The rates of a layout price the nodes without an edge on their own**
  (`elkServer.rates`, `unconnected`), up to as many as a product measured.
  elkjs lays out a flat view of a thousand such nodes in a second, and a
  product whose elkjs goes with the square of a pass had it estimated at
  twenty, which refused the view without Java. `msPerNodeCubed` is a rate for
  a wide pass of thousands of nodes. Both are optional, and the platform's
  own rates are as they were.
- **A producer can keep the runs of its automaton open**
  (`graph.meta.foldRuns: false`). Three states or more in a row are folded
  into one that lists the actions between them, which hides what a state says
  of itself: the share of a run's time an action takes, in a timeline's
  action graph. The ways into a hub are stubs as before. Unset, runs are
  folded as they were.

- **Local versions of the packages** (`npm run pack:local`,
  `npm run use:local`), for the products to build on between two releases,
  which are a few days apart. `scripts/pack-local.mjs` packs the checkout as
  the next minor release with `-dev.<n>` after it (`0.13.0-dev.1` while the
  checkout is at 0.12.0) into `local-packs/<version>/`, with the commit in
  `SOURCE`. `scripts/use-local.mjs <product> [<version>]` puts it into each
  place the product loads a package from, workspaces included, and leaves its
  `package.json` and its lockfile on the release; `npm install` there puts the
  release back. A local version never goes to npm: it must be a prerelease,
  and `pack-packages.mjs` stamps it only on the staged copies.

- **The packages are published to npm** under `@dialogram`, by
  `.github/workflows/publish.yml` when a tag `packages-<version>` is pushed.
  npm trusts the workflow (trusted publishing), so no token is stored, and
  each tarball records where it was built (provenance).
  `scripts/publish-packages.mjs` publishes the tarballs of
  `pack-packages.mjs` in the order the packages depend on each other, skips
  a version already published, refuses a tag that is not
  `packages-<version>`, and with `--trust` names the workflow as the
  publisher of every package once they exist.
- **The packages can be packed for npm** (`npm run pack:packages`). Each of
  `@dialogram/shared`, `diagram-server`, `diagram-client`, `sidecar-toolkit`
  and `extension-core` builds to `lib/` (`npm run build:lib`): ESM, one file
  per source, compiled by esbuild with the tsconfig of the package, so the
  legacy decorators inversify needs stay, and declarations from `tsc`. A
  packed package resolves to `lib` through the `exports` under its
  `publishConfig`; in the checkout every package still resolves to its
  sources, so products built against a checkout build as before. All are at
  0.10.0 and no longer private. Every import is a declared dependency. GLSP,
  inversify and reflect-metadata are peer dependencies, so a product holds
  one copy of each, the one the platform uses. `@dialogram/diagram-client`
  ships the stylesheets and the prebuilt stock client, and
  `@dialogram/diagram-server` the ELK server jar. Nothing is published yet.
- **`@dialogram/build`**, a package for building a product:
  `dialogramBuild` and its checks, `singleCopy` (the plugin that resolves
  GLSP, inversify, reflect-metadata, sprotty and elkjs from one folder, and
  `extraCopies`, which finds a second copy in a bundle) and
  `copyDialogramAssets`, which takes the files from the installed packages
  when no checkout is named. `scripts/esbuild-dialogram.mjs` and
  `scripts/dialogram-assets.mjs` re-export it, so products that import them
  from a checkout build unchanged. `dialogramBuild` takes `packagesDir: null`
  for a product that installs the packages.
- **A consumer smoke test in CI** (`npm run test:consumer`): a product built
  from the packed tarballs is type-checked against their declarations,
  bundled (one copy of each package of the realm, legacy decorators, every
  file of the platform from `lib`) and loaded in Node, and its assets are
  copied from the installed packages.

- **What a run asks for can depend on the file and the graph that runs.**
  `SidecarProfileInput.runInputs` takes a function besides the list: it is
  given the file and the graph a run names, and answers the inputs to ask
  for, at once or as a promise. An empty list asks for nothing. The chat's
  run asks it too, and so does a resumed run that `cliRunArgs` starts
  afresh. Why it failed is in the run output. The list still does what it
  did.
  `RunInput` and `RunInputsRequest` are exported. Optional and additive:
  the API stays at 0.9.0, and a product that gives a function needs the
  packages that have it.

- **A product whose CLI has a `run` of its own says what a run takes**
  (`SidecarProfileInput.cliRunArgs`, `runInputs`). The run driver built one
  command line only, the workflow runtime's: `run <file> --out-dir <dir>
  --keep-intermediates`, `--workflow`, an `--input <name>=<value>` per
  input, the agent-tool and ACP flags of the settings, and
  `--elicit-socket`. A CLI that takes none of these refused every run from
  its diagram. With `cliRunArgs` the product reads the run (the file, the
  resolved output folder, the workflow, the namespace, and each input with
  its value) and says the arguments itself; the run then takes those alone,
  with no flag of the runtime's and no question socket. `cliResumeArgs`
  still applies. With `runInputs` a diagram the sidecar exports asks for
  the inputs the product names, the way a diagram drawn from a plan asks
  for the plan's: a `File` input is picked as a file, offering the one
  picked last, and any other is typed. The chat's Run tool then takes
  values for them too. A product that says neither runs as before.

- **Choices of a variant from the sidecar, as the new rows of the type
  pick** (`CreateNodeVariant.choicesOp`, `choicesInTypePick`,
  `CreateNodeVariantChoice.typeName`). A variant may ask the sidecar for
  more choices (`choicesOp`, the bare name of a query and its args), which
  answers them in `diagnostic.choices` in the shape of a choice without a
  follow-up. They are offered after its own, and one with the same `args`
  takes the place of its own. A sidecar that does not list the query, or
  fails it, leaves the choices as declared. With `choicesInTypePick`, each
  choice is a "new" row of the first question (`$(add) <label>`, under a
  "New <kind>" separator) beside the types that exist, in place of one
  "Create new…" row and a question after the class name. The name box then
  holds the `typeName` of the choice, made unique among the types listed
  and the names the file defines (`Critic2`). A node of a class that
  exists is asked only what describes the node. An agent's create with
  `args.createType` now makes the type of such a variant too (it was
  refused for any variant), with the arguments of the choice it names
  (`args.template`, say). Arguments that match no choice are refused with
  the list, and a create without `args.type` names the choices as well as
  the types. `create-task-type` takes an optional `template`, sent
  to the sidecar's `createTaskType` only when given. All of it is optional
  and additive: the API stays at 0.9.0, and the API object lists what its
  assembler understands in `createNodeFeatures` (`variantChoices`), so a
  product declares such a variant only on a platform that shows it.
- **A product names its diagram editors in its `package.json`**, as
  `"dialogram": { "diagramEditors": ["<viewType>", …] }`. A platform reads
  the key from every installed extension, again when the extensions change,
  beside the profiles activated on it. A product with a platform of its own
  knows the diagram editors of the others that way: opening a file never
  lands in one of them in place of the file's text editor. Without the key,
  only the profiles activated on the platform count, as before.

- **The end of a run, told to the product** (`DiagramProfileHandle.onDidEndRun`).
  It fires for each run the profile's run driver started (the run command,
  the diagram's run button, the chat's `run_workflow`) as soon as the
  process has ended and the diagram shows the end: the file, the graph that
  ran, `clean`, `failed` or `stopped`, the run's folder and, for a failure,
  its headline. Before it a product heard of a clean end only when the run
  command returned, after the person closed "Workflow run finished.". A run
  started outside the IDE that a diagram follows is not told. The driver
  tells it through `DiagramRunHost.runEnded`. Both are optional and
  additive: the API stays at 0.9.0, and a product checks for the event
  before subscribing.
- **Installing a product's Python tool from PyPI**
  (`@dialogram/sidecar-toolkit/python-tool-install-host`,
  `PythonToolInstaller`). It runs pip in a terminal of its own, with the
  Python of the workspace: one picked with its Choose another Python (kept
  for the workspace), else the interpreter the Python extension selected,
  else `python.defaultInterpreterPath`, else `python3`. It finds what pip
  installed in the scripts folder pip wrote to (the interpreter's own or,
  after pip's `--user` fallback, `~/.local/bin`), and writes the product's
  command settings (`<ns>.cliCommand`, `<ns>.sidecarCommand`, any the
  product names) when the `PATH` does not find the installed tool: only
  those that do not name it already and whose script pip installed, asking
  first when the person set one to another. It checks the install by
  running the first command as a run starts it (`-m <module>` when the
  setting names a Python interpreter and the command gives its
  `pythonModule`), tells each check (`onDidCheck`), and checks again on a
  change of that setting, on the focus, and when a terminal closes. A
  product gives the package spec, the settings and its names; nothing else
  of it is in the module. A product imports the module by its path and
  bundles it: it needs no platform API and imports nothing of the
  platform's DI, so it works before the platform is up or when the platform
  found has another API version. The path resolves in a bundle built with
  `dialogramBuild` or `dialogramAlias`; a product with a resolver of its
  own maps `@dialogram/sidecar-toolkit/<path>` to
  `packages/sidecar-toolkit/src/<path>.ts`, and its tsconfig `paths` too.

- **A product may name no workspace connectors file**
  (`AcpConnectorFiles.workspace` is optional). A product that opens files
  from anywhere, such as a viewer, declares its chat's connector with the
  user's file alone: the chat then reads no connectors file of the folder
  it starts in, so a file's own folder can neither bring a connector nor
  replace one (a `[connectors.opencode]` there no longer replaces the
  built-in). The known connectors and the user's file are read as before;
  only the user's file is watched, and a connector that is not known is
  said with the user's file alone. A declaration that names both files
  reads both, as before. What the agent's program reads of that folder
  itself (opencode's own `opencode.json`) is the program's, and so is what
  a product's run reads for the connector it is given (`runAcpFlags`). The
  sidecar profile's `acpConnectorFiles.workspace` is optional too; product
  code that reads `files.workspace` now gets `string | undefined`.
- **Lines in a node's middle** (`meta.body`): a column centred between the
  names of its inputs and of its outputs (under the inputs' and over the
  outputs' where the flow runs down), its lines from its left edge, in the
  fixed-width font of a node's lines, in the place of the family's mark. The
  node is wider between its names by the column, and taller when the column
  has more lines than the node has rows. A long line is broken onto the next
  after a space or a comma rather than cut, up to `NODE_BODY_MAX_LINES`, the
  last ending in an ellipsis. A line's kind is the product's to colour
  (`text.node-body-text.node-body-<kind>`).
- **The stock node and frame for a product's own server** (`stockNode`,
  `stockFrame` and `framePin` from `@dialogram/diagram-server`). A product
  that builds its own model draws a node as every producer's is drawn: the
  header in its family's colour with the `+` of a node that opens, the
  ports named on its sides, its lines and its type under it, sized by the
  graph source itself and under the product's own ids. An open node is the
  stock frame with its `−` and its pins. Each port is drawn as itself, an
  input on the left and an output on the right, as the frame's pins are (no
  side, group or bus is read), and a kind drawn as something other than a
  node (a boundary, a state, a branch, a loop) is refused.
- **What a node's `+` says when pointed at** (`wf:openTitle`), where the
  producer has more to say than "Open <name>".
- **A frame and its toggle for a product's own server and client.**
  `settleFrames`, `isUnwiredPin` and `placeUnwiredPins` from
  `@dialogram/diagram-server`: a product with a layout engine of its own
  keeps room in a frame for its pins' names, and places the pins no edge
  ends on itself, as the stock engine does. `nodeOpenToggleModule` (and
  `bindNodeOpenToggle`, `bindToggleAnchor`, `NodeOpenToggleMouseListener`)
  from `@dialogram/diagram-client`: the `+` and `−` of a node that opens in
  place, and the anchor that keeps it still, for a product that composes
  its own client without the stock features. The stock features bind the
  same, once when both are loaded; the bus toggle stays with them.
- **A product's own panel answers a diagram export**
  (`answerDiagramExport` and `DiagramExportHost` from
  `@dialogram/extension-core`). A panel that draws diagrams with the
  platform's client in a webview of its own (the panes of a diff) passes the
  webview's messages to it: the export's question is asked, the file saved
  through VS Code's dialog beside the source, or in the folder the panel
  names, and a failure said, as in a diagram editor. The editor provider
  answers through the same function.

- **An estimate of a layered layout, before it runs**
  (`@dialogram/diagram-server/server/layout-cost`). A layout is costed pass
  by pass: a pass is what one container lays out, its nodes and the edges
  among them, with no positions and no sizes. `layerSpan` layers the nodes by
  their longest path, as ELK does, and sums the layers each edge spans (every
  layer an edge skips is a dummy node to ELK, which is where its time goes).
  The edges of a cycle are turned round as ELK turns them, by its greedy
  order, and a port of a container that an edge of the inside ends on is a
  node of the pass, as it is to ELK. Nodes another algorithm lays out (a
  force, a tree) are in no estimate, and are counted (`unpriced`).
  `estimatePassMs` turns a pass into milliseconds with the rates of an engine,
  and `estimateElkLayout` does both for the ELK graph about to be laid out,
  with the rates of the preset the graph asks for (`LAYOUT_RATES`: elkjs and
  the ELK server on the default, middle and fast presets, and on the default
  one with the options of Untangled and Free Ports). A product costs
  what it has not laid out yet the same way (what opening a collapsed
  container would take): it builds the passes from its own model, says which
  edges only order the layers (`counted: false`) or run against the flow
  (`orders: false`), and gives the rates it measured on its own layout
  options. The rates of the platform are measured by
  `test/layout-rates.measure.test.ts` and fitted by
  `scripts/fit-layout-rates.mjs`, on 84 generated networks of 30 to 10,000
  nodes and 24 of them again as Untangled lays them out, and checked on
  seven graphs of a real design. The estimate is good to about a factor of
  two.

- **The layout rates of a product** (`DiagramProfile.elkServer.rates`,
  `ElkServerOptions.rates`). The rates of the platform were measured with its
  own layout options, and a product that lays out with other options can be
  far from them. mlir-viewer has a configurator of its own: one function of
  6,172 nodes, 5,960 of them in one block, is 24 s on elkjs by the middle
  rates and 12 min by the rates mlir measured, and elkjs was still on it
  after 35 minutes. A product that measured its layout names its rates
  beside its jar. `auto` then chooses the engine by them, a layout elkjs is
  not to take is refused by them, and the log gives their estimate beside
  the time a layout took. One set prices every layout of the product, so a
  product that lays out with the presets of the platform names none, and is
  priced as before. Rates that are not four numbers for each engine, one of
  them above zero, are said in the log and left out.

- **A `ram` flow symbol.** The flow symbols (`FlowSymbols`, the dataflow
  pictograms a product draws a node as) have a 29th kind, `ram`, in the
  memory family: a memory itself, with no operand and one result. `memory`
  stays the interface that the loads and the stores of a memory go through.
  The ram is drawn as the stack of a load, longer, with its shape (`text`)
  after it, and it says `ram` when no shape is given. A product on an older
  platform gets no spec for the kind and draws its node as before.
- **Sixteen more flow symbols**, which makes 45 kinds. A product that names
  none of them draws as before, and no drawing of the 29 kinds changes.
  - Decisions, in the choice family: `first`, `priority` and `race` are a
    rounded block with an italic F, P or R. The input a priority waits for,
    its first, ends in a bar on the edge of the block. The flags of a race,
    its last operands, end in a dot as a condition does. `share` is a mux
    over a branch, for a unit that several operations take turns on: the
    unit hangs off the side at the waist. Each operation is numbered in a
    band at either end, clear of the slopes and of the pins of the unit.
  - A pass that does one more thing, in the branch family: `tap` gives a
    second result out of its side when a token passes (`variant: 'at-valid'`
    taps the base, for one that says so when the token is first offered),
    `stand-in` takes what stops it on the side and answers 0, and `stall` is
    a die on the wire, for one that holds a token back at random. Several
    signals that stop a stand-in meet on a rail beside it, which ends in the
    dot one signal would.
  - `dead-buffer`, in the storage family: a buffer crossed out, with an input
    and no output.
  - Channels, in the bundle family: `no-ready` draws a channel wide with its
    ready coming back to a bar, and `valid-merge` two channels with the valid
    of the first going over to the second.
  - Speculation, a family of its own, `spec`: `speculator`, `spec-save`,
    `spec-commit`, `spec-save-commit`, `spec-branch` and `spec-tag`. A token
    that is a guess is a ring and one that is not a dot. The family is purple
    (`flow-spec` in `flow-symbols.css`), the chart colour that forks and joins
    have and show on no body.
  - `FlowDepiction.group` is new: the flags of a race, and the operands of
    the unit a share serves. A share needs it, since its pins follow from it
    (`n` operations of `group` operands give `n × group + 1` operands and
    `n + group` results), and gets no spec without it or with other counts.
    A race whose `group` is no count of its operands draws no flag.
  - A symbol with several pins on its side spreads them along it, a pin pitch
    apart: the signals that stop a stand-in, the unit of a share, the three
    answers of a speculator, the two controls of a save and commit.
- **Find in the diagram.** The palette's loupe opens a box at the top of
  the palette that finds nodes in the model, not in the drawing, so a node
  off screen or too small to be drawn at the zoom is found too. It matches a
  node by its name (`cal:entityName`, or the label of a frame) and by the
  text a producer adds for find (`wf:searchText`, one text, or a text per
  field). A root that names fields (`wf:searchFields`, `[{ key, label,
  title? }]`) gets a tab per field. A query can be a regular expression.
  With one node selected that holds others, the search stays inside it
  and the chip says so, following the selection while the box is open.
  Each row ends with the name of the node the match is in (its line, inside
  a scope of that name), and a node's `wf:searchDetail` tells like matches
  apart. A click, or Enter for the first row, selects the hit and centres
  it, at the zoom shown where names are drawn there, else fitted no closer
  than 1:1 (a product whose matches are read in the detail of a node says
  that zoom, `ViewToolPalette.findReadableZoom`). In a palette that lists tools the same text filters the tools,
  as GLSP's field did. The box is `DiagramFindPanel`, its search
  `findMatches`, and its styles `diagram-find.css`.
- **A failed build keeps the diagram.** A file that built before and fails
  to build now (a syntax error typed halfway) keeps the graph it last built
  for the same view, dimmed under a red bar: the first error of the build
  (`file:line:col: message`), the time the diagram shown was drawn, and "Go
  to line N", which shows the error in the text beside the diagram. The
  graph can still be selected, traced and opened, and is read-only while it
  lasts: an operation that would change the file is refused with a message,
  whichever way it comes (a tool, a key, a paste, the chat), and one that
  only moves, routes or lays out is taken. The next build that succeeds takes the bar and the dimming away. A
  file that never built shows its failure as before. A model source marks a
  failure with `GraphDocument.failed` (the toolkit's failure document does),
  and a document that reports errors with no node to draw (a sidecar's empty
  partial graph for a syntax error) counts as one too. The root carries
  `wf:staleSince` and `wf:staleError`. The bar and the card
  of a file that built nothing to draw are `GraphStatusView`, bound in the
  base module for every product, with their own `graph-status.css`. The
  palette, the floating buttons, the crumbs, the chip and the docked panel
  move below the bar. A plain open of a file takes `beside: true` in its show
  options.
- **A reveal that selects a whole range.** `ctx.revealRange` (a profile's
  `onWebviewMessage` hook) takes an `endLine` and an `endColumn`, and selects
  from the start to the end: a double click on an operation selects all of
  it. A range with no end is a place at its start, as before, and so is one
  whose end is not a line or a column or comes before the start.
- **`activeSourceInWindow`** from `@dialogram/extension-core`: the file a
  product's own command with no argument is about (the active diagram's,
  else the active text editor's, else the active tab's), as the platform's
  own commands find it.
- **Export SVG asks what the file holds.** The command and the palette's
  button offer full detail (at 1:1, every name and port, what is off screen
  included), as displayed (the screen at its zoom) or the structure only (as
  displayed, without the ports), in a quick pick that names what the zoom
  leaves out. A full-detail export draws the whole diagram first: until now
  what lay off screen was culled from the file. A surface's PNG is not asked.
  `exportSvg(target)` exports a node of a product's own with the same
  question, `setSvgExportViews` says what a product's views leave out (the
  structure's selector, what they stop drawing below a zoom), and
  `drawsEverything()` is true while a full-detail export draws, for views
  with a render budget of their own. `VscodeUi.quickPick` takes a `title`.
- **The selection trace reads what a server says of its model**, so a product
  with a diagram module and element types of its own can use it. On the root,
  `FLOW_DIRECTION` (`wf:flowDirection`) says the diagram runs `'DOWN'`: a wire
  drawn back up is then walked against its arrow, as one drawn back to the
  left is where the root says nothing. On a node or an edge, `TRACE`
  (`wf:trace`) names its part, a `TraceRole`:
  - `frame` on a node: it is only a frame around what it holds, as a group
    is. A path passes through its ports and it is never on one. This holds
    while the node holds a node: drawn closed, or empty, it is on a path as
    any node, so a server can say it of a kind of node, open or not.
  - `stop` on a node: a path reaches it and ends there (a register, a state
    variable). An edge into or out of it is read by its arrow, every piece of
    it across frames and every piece that shares a frame port with one of
    them. Selected, it is traced as any node, and where what reads it leads
    back to what writes it the trace is cut to those two, as on any cycle.
  - `arrow` on an edge: it is read by its arrow wherever it is drawn (a call,
    a transition between nodes of another type than a state).
  - `off` on an edge: no path runs along it (an order between two nodes).
    It fades with what is off a path, and selected it is drawn with the two
    nodes it joins. It is not followed across a frame, so a server does not
    cut it at one. A selected container leaves the ones it holds as they
    are, with the rest of what it holds.

  `@dialogram/diagram-client` exports `SelectionTraceListener`,
  `SelectionTraceFeedbackCommand`, `TraceCss` and the functions that work a
  trace out, for a module that does not load the base module. A model that
  says none of this is traced as before, with one exception under Changed.

- **The asset contract, and a helper that copies it**
  (`scripts/dialogram-assets.mjs`). The files a product built on Dialogram
  ships beside its own, relative to its assets folder: the stock client
  (`dist/webview/diagram-client.{js,css}`), libavoid for the webview
  (`dist/webview/libavoid.{mjs,wasm}`) and for the host
  (`dist/libavoid/libavoid-node.mjs`, `libavoid.wasm`), the ELK server jar
  where the profile names it, and their licenses. `copyDialogramAssets`
  copies them from a Dialogram checkout into the folder of a product, and
  writes only a file whose bytes changed. The stock client is now built into
  `packages/diagram-client/dist`, and the Dialogram extension copies it and
  libavoid through the helper, so its VSIX holds the same files as before
  (its own license stays the VSIX's `LICENSE.txt`, not
  `dist/dialogram-LICENSE`). A build that writes the client but cannot copy
  it fails. The
  diagram server looks for libavoid in the assets' `dist/libavoid` first
  (`useLibavoidFrom`), then beside its bundle as before.
- **The palette's header and its opening are the product's to say.** For a
  product whose palette extends `ViewToolPalette` (README of the client, "The
  palette"). One that asks for none of it has the header, the first state and
  the folds it had; what moves for every product is under the last two points.
  - Buttons of the product's own in the header (`headerButtons`, each a
    `PaletteButton`: a codicon, its words, whether it can act and is pressed,
    its cluster, what it does), in the platform's order and with its lines.
    `headerButtonsChanged` has them changed where they stand, with the focus
    kept. A disabled one is dim, said to be disabled, and does nothing. A row
    with buttons of a product's goes on in a second one where the palette has
    not the width.
  - Buttons of the header a product does without
    (`clientBehavior.paletteButtons`, each `false`: `select`, `eraser`,
    `marquee`, `validate`, `grid`, `debug`, `find`, `feedback`, `fit`,
    `export`, `run`, `stop`). They are not made. A name the header does not
    have is warned about. The highlight that `feedback` hid is then shown.
  - The palette opened, minimized and asked about by the product
    (`openPalette`, `isPaletteOpen`, `paletteTurned`), without the reader's
    own choice changed unless `keep` says it is theirs; and how it opens while
    the reader has not chosen (`opensPalette`), also said late
    (`openingChanged`). The groups of the view options the same
    (`foldsViewOptions`).
  - A palette that overrides `createHeader`, or calls `drawToggle` by its
    name after it set the palette's height, works as it did.
  - Moves for every product: **the palette's button can be seen on a dark
    theme and used from the keyboard.** It has the colour of the theme's icons
    (`icon.foreground`), where GLSP draws one dark grey, and the ground of the
    header over a surface. It is a button to a screen reader, named and with
    `aria-expanded`, reached by the Tab key before the header's own and turned
    by Enter, Space or a press anywhere on it, and it keeps the focus. While
    the palette is minimized the Tab key no longer goes through what is in it.
    The rules are in `palette-buttons.css`, which `diagram-client.css`
    imports; a product with a stylesheet of its own in its place imports it
    too, or its button has GLSP's grey and Tab goes through a minimized
    palette. The press is the button's to hear, no longer the icon's in it.
  - Moves for every product: **the client scrolls its own lists alone.** The
    property panel brought the port picked into sight with `scrollIntoView`,
    which goes on to the frames around the webview: VS Code's holder of it
    moved by a few pixels, and the whole page stood higher until the next
    press. The panel, the context menu and find now scroll their own list, and
    no `focus()` of the client scrolls the page.
- **A run stopped by stages, for a command-line tool that stops in steps of
  its own on a signal.** A product whose tool stops as on a terminal's Ctrl-C,
  pressed once to stop when its work in progress has ended and again to stop
  at once, says so in its profile input (`runStop: { signals: ['SIGINT',
  'SIGINT'] }`, `WorkflowStopStages` of `@dialogram/sidecar-toolkit`). Each
  press of Stop then sends the next signal to the run's process group, as a
  terminal sends Ctrl-C to its foreground group, with no kill timer: a tool
  that waits minutes for its work in progress is not killed 1.5 s later. A
  press counts once its signal is sent, and a press within 500 ms of the last
  is ignored, with a line in the output, so that a double-click is not the
  second stage. The run is then stopping, and two places say so and name
  the next press in the product's words (`offers`, by default "Stop at once"
  and then "Kill the run"): the diagram's Stop, whose tooltip names it and
  which wears the colour of a warning, also in a diagram opened while the run
  stops; and the run's progress notification, which ends with the run. The
  output says each press and its signal. A press after the
  last signal kills the group (SIGKILL), and so does `killAfterMs` after the
  last signal, where the product gives it. A run a press signalled is told by
  how it ended and by its record: an exit with 0, or an end by the signal
  whose record says no error, is a run that finished by itself, told as
  finished; any other end of its own is a failure, told as one; an end by a
  signal the stop sent, with no record or a record of an error, is a stop,
  never offered to be fixed. Where the tool left a queue trace that can be
  resumed and the product gives `cliResumeArgs`, the notification offers to
  resume a stopped run from where it stopped, as the chat resumes a failed
  run, and the chat's `run_workflow` says it can be. The platform hears it as
  `stopped`, now with the run's folder. Closing the window, or the extension
  deactivating, sends the first signal to a run no press has stopped, and
  does not wait for it. On Windows, where Node cannot send a console signal to
  a process group, a run is stopped as before, and stages that cannot be used
  (`'SIGFOO'`) are stopped as before too; in both cases the output says why at
  the run's first press. The diagram's Stop hears of the stop through the
  run's execution events (`RUN_STOP_EVENT_TYPE` of `@dialogram/shared`),
  which a client older than it ignores; the host holds the run's current stop
  apart from the bounded replay of those events, and gives it to a diagram
  that opens until the run has ended. Two limits: a signal in the first
  instants of the tool's start, before the tool has set up its own handling
  of it, meets the tool's default handling; and processes the tool started in
  a session of their own are not in the group, and are the tool's to end, at
  the kill too. A product that says nothing is stopped as before: SIGTERM,
  and SIGKILL 1.5 s later, on every press.
- **Arguments for one run, from code of the extension host.** The run
  command of a command-line tool's diagram takes, under the key
  `RUN_EXTRA_ARGS` of
  `@dialogram/sidecar-toolkit`, a list of strings for that run only: what a
  person allowed at that moment, such as a notification's "Run Again" with a
  permission no file of the workspace may grant. They go at the end of the
  command line, after the driver's arguments and the product's (`cliRunArgs`,
  `cliResumeArgs`), for a fresh run and a resume alike, and the output shows
  them. No later run inherits them: not the next run, the stepper's resume,
  Resume of a stopped run or the chat's resume of a failed run. The key is a
  symbol, so that nothing that reaches the command as JSON (a diagram
  webview's command bridge, a viewer's command, the chat's tools) can carry
  them; a field named `extraArgs` is ignored with a line in the output, and
  so is a value that is not a list of strings. Before, a product could add
  an argument to one run only by resuming it at step 0 with an allowance its
  `cliResumeArgs` took once, and a run with no queue trace to resume from
  had to be run in a terminal, where the diagram did not follow it.
- **A product names the folder its runs go to.** A relative run-output
  setting was read from the folder of the workflow file, so a product whose
  files sit in a folder of their project (`<project>/src/flow.py`) had its
  runs in `src/wf-out`. The profile's `runOutputBase(file)` (an absolute
  folder, found synchronously) now names the folder a relative setting is
  read from, and every place that names a run's folder takes it: the run's
  `--out-dir`, the live records the driver watches, a run started in a
  terminal that it follows, the folder a failed run is resumed from, and the
  viewer overlay, agent context and run history the diagram reads
  (diagram-server `runOutputFolder`, one rule for the driver and the
  server). A product that gives none keeps the file's own folder; an
  absolute setting is used as it is. The runs already written in the file's
  own folder before a product gave a base stay readable: the history lists
  them among the new ones by the runs' own times, the diagram shows one
  chosen from it, and it is resumed from where it is; new runs go to the new
  folder only, and nothing is moved or copied. A run started in a terminal
  from the file's own folder after a base was given, by a tool whose default
  folder is that of where it starts, still writes there: the driver follows
  it and the diagram shows it, live and once ended, as a run of the base's
  folder (the live record written last of the two folders wins, of the
  runs whose stream answers: a file a killed run left in one folder never
  hides a run going on in the other; the two folders' times are compared as
  their file systems stamp them; and the latest run is the latest by its
  time). A run id found in both folders is
  the base folder's run. A run-output setting that is not a string (a number,
  an object) made the run and the diagram's reading of runs throw; it now
  means the default, `wf-out`. The base is called often (every poll of an
  open diagram, every model load) and must be cheap and pure; one that
  throws or answers a relative path is warned of once. On a platform older
  than this release the server ignores `runOutputBase` and
  `runOutputDirSettingKey`, and a product whose bundled toolkit writes under
  its base shows no runs in its diagrams there.
- **A diagram reloads at the firings of its own file's run only.** The live
  records of a run are watched in the folder the file's runs go to, and every
  open diagram whose folder held a changing record was reloaded at each
  firing. With a base that puts a project's runs in one folder, that was every
  open diagram of the project. A record that names another file
  (`sourcePath`: one file by its real path, a folder opened through a link
  resolved and two hard links two files, without case on Windows and macOS,
  where the editor's drive letter is lowercase and the tool's is not;
  diagram-server `same-file`, one module for the driver and the server) no
  longer reloads it.

### Changed

- **`ExecutionNodeStatus` has a fifth member, `stopped`** (it was `idle`,
  `running`, `succeeded`, `failed`). A product that maps every status to
  something, a `Record<ExecutionNodeStatus, …>` or a `switch` that checks
  it has handled every status (`const never: never = status`), no longer
  compiles against this release: TypeScript says the map lacks `stopped`
  (TS2741) or that `"stopped"` is not assignable to `never` (TS2322). Add
  the member: it is a firing the run's stop interrupted, drawn as described
  under Fixed. A status source may now return `stopped` for a node, and the
  overlay draws it; one that never does sees no change.
- **GLSP 2.9.0** (2.7.0 before). Every `@eclipse-glsp` package the
  packages ask for is at 2.9.0. sprotty stays at 1.4.0, inversify at
  `^6.1.3` and reflect-metadata at `^0.2.2`, which is what GLSP 2.9.0 asks
  for. elkjs stayed at 0.10.0 with it, the release the ELK server was built
  on (both are at 0.12.2 since, see the next entry): GLSP's ELK layout module
  asks for `^0.11.1` since 2.8.0, and the `overrides` of the root
  `package.json` hold it to the platform's elkjs, as they did for its
  `^0.10.1`.
  The override of lodash is gone: GLSP no longer depends on lodash, and the
  development tools that still do ask for a release that has the fixes.
  `glsp-release.test.ts` holds the packages and the install to the one
  release. A product raises its own pins of `@eclipse-glsp` packages to
  2.9.0 with `@dialogram` 0.13.0, each of them, since npm refuses two
  releases of a peer, and holds its `elkjs` override to the platform's. A product
  with code of its own on GLSP reads GLSP's changelog: a click without a
  drag on one element of a selection of several now selects that element
  alone, an action built by hand without the fields its kind requires no
  longer passes its guard (`CenterAction.is` wants `elementIds`,
  `MoveViewportAction.is` `moveX` and `moveY`), marker, command palette and
  validation texts are shown as text, not HTML, and a context menu item
  provider is bound to `TYPES.IContextMenuItemProvider`.
- **elkjs 0.12.2, and the ELK server 0.4.0 on ELK 0.12.2** (elkjs 0.10.0
  and `elk-server-0.3.0-all.jar` on ELK 0.10.0 before), their latest
  releases. The two engines stay on one ELK release:
  `elk-server-parity.test.ts` has them lay its graphs out alike, node for
  node and route for route. The jar bundles Guava 33.8.0-jre and Gson 2.15.0
  (33.7.2-jre and 2.10 before) and still needs Java 17. The root `overrides`
  hold GLSP's ELK layout module (`^0.11.1`) to 0.12.2 too, so the install has
  one elkjs. The layout rates stand. The graphs they were fitted to were laid
  out again on ELK 0.12.2: graph by graph, elkjs 0.12.2 takes 0.99 times what
  0.10.0 took at the median and the new server 0.96 times what the old one
  took, every time is within a factor of two of its estimate but those of the
  smallest graph, and the seven RISC-V graphs they are checked on stay within
  a factor of three. The two fixtures hold the new times (see
  `LAYOUT_RATES`). A product that takes
  this release names `elk-server-0.4.0-all.jar` in its profile and its build
  (`copyDialogramAssets` refuses the old name), and sets its own `elkjs`
  override to 0.12.2. ELK 0.12.2 does not lay every graph out as 0.10.0 did:
  laid out once by each elkjs, the two graphs of the parity fixtures
  (`test/fixtures/elk-parity`) had 18 of 58 and 14 of 126 placements moved
  (the height of one drawing, the routes of edges in both), so a layout made
  anew can differ from the one a product had before.
- **Dialogram needs VS Code 1.90 or later** (`engines.vscode`, `^1.67.0`
  before). Its extension host has to run Node 20: the chat uses `fetch` and
  `structuredClone`, and GLSP and the diagram's MCP server take random ids
  from the global `crypto`, which Node 18 has only behind a flag. 1.90 is
  the first VS Code whose extension host runs Node 20. The READMEs of the
  packages say so (they said Node 18). The code is still compiled against
  the types of VS Code 1.67.
- **`@dialogram/shared` no longer asks for `@eclipse-glsp/protocol`, nor
  `@dialogram/diagram-client` for `@eclipse-glsp/layout-elk`**: neither
  imports it, in its sources or in what it ships. A product's install holds
  both as before, through GLSP's server and `@dialogram/diagram-server`,
  which use them. `declared-dependencies.test.ts` holds each published
  package to importing every peer it declares.
- The button that switches between the workflows of a file is not shown where
  the one on screen is all the file has.
- **Every package has a README**, which its npm page shows: what it is for,
  the install command with its peer dependencies, an example that was built
  from the packed packages, its main exports and what to mind. The one of
  `@dialogram/diagram-client` keeps its contract and has lost what was out of
  date: the build is `dialogramBuild` and `singleCopy` of `@dialogram/build`,
  the package has an `exports` map, the page needs one element with the
  client id, and its examples pass a strict type check.
- **The packages are at 0.14.1** on npm. Since 0.14.0 they have a stop of a
  run by stages of signals, for a command-line tool that stops in steps of
  its own (`runStop` in the profile input), and arguments for one run
  (`RUN_EXTRA_ARGS`). Both are asked for: a product that states no `runStop`
  is stopped as before, and a run that is given no arguments of its own has
  the command line it had. The platform API stays at 0.9.0.
- **The packages are at 0.14.0** on npm. Since 0.13.0 they have a tree of the
  workspace's definitions in a view of the product's, with its own icons and
  those of the folders it names; the palette's header and its opening as the
  product's to say; a refresh that asks for the file to be read again; the
  warnings of an edit written and its outcome in the panel that asked; buttons
  on the lines of a fact; and elkjs 0.12.2 with the ELK server 0.4.0. What
  moves for a product that asks for none of it: it names
  `elk-server-0.4.0-all.jar` in its profile and its build and sets its own
  `elkjs` override to 0.12.2 (see elkjs 0.12.2 above); ELK 0.12.2 lays some
  graphs out otherwise than 0.10.0 did (positions, a drawing's size, the
  routes of edges), so a layout made anew, an SVG exported of it or a layout
  a product's tests hold may change; a producer that answers an edit it wrote
  with `diagnostic.warnings` has them said to the person, in one
  notification; the palette's button has the colour of the theme's icons, is
  reached by the keyboard and hears the press itself, no longer the icon in
  it, and the Tab key no longer goes through a minimized palette (a product
  with a stylesheet of its own in place of `diagram-client.css` imports
  `palette-buttons.css` for both); the client scrolls its own lists alone, so
  the page no longer stands a few pixels higher after a port is picked; and
  the MCP tool `modify-nodes` no longer answers a rename with an error. Every
  other addition is asked for: a call a product makes today does what it did.
  The platform API stays at 0.9.0.
- **The packages are at 0.13.0** on npm. Since 0.12.0 they have tables
  along the bottom of the canvas and what a surface says of the whole drawing,
  the keys that move a surface's own view, local versions of the packages
  between two releases, a view queue and a state store among the flow
  symbols, GLSP 2.9.0, the model of a chat's session in its picker, and the
  undo of a producer's write that VS Code refused to copy into the editor. A
  product that takes them raises its own `@eclipse-glsp` pins to 2.9.0 with
  them and needs VS Code 1.90 or later (see GLSP 2.9.0 above). The platform
  API stays at 0.9.0.
- **The packages are at 0.12.0** on npm. Since 0.11.0 they have inputs of a
  run that depend on the file and the graph, rates of a layout for the nodes
  without an edge, runs of states that a producer keeps open, the fixes of the
  sidecar toolkit and the light entry, and their READMEs. The platform API
  stays at 0.9.0.
- **The packages are at 0.11.0** on npm. Since 0.10.0 they have the view, the
  pointer, the editable rows and the search of a diagram surface, the names
  of Run and Stop, the undo of edits made in the editor, and text fields that
  keep their own undo keys. The platform API stays at 0.9.0.
- **The platform's chat settings are read under the product's namespace
  first.** `useGlspMcp`, `autoLayoutAfterEdits` and `opencodeCodeMode` are
  read as VS Code reads one key: the narrowest scope that sets either
  `<ns>.chat.<key>` or `dialogram.chat.<key>` decides, and in it the
  product's key comes first. Set nowhere, the product's declared default or
  the platform's holds. A product that bundles the platform
  can declare the three keys beside its other chat settings, and a person
  who set `dialogram.chat.<key>` keeps what they set. Nothing changes for a
  product that declares none of them. The refusal of a slash command names
  the key that turned the tools off.

- **A selected edge that ends at a port on a frame with no edge beyond it has
  that frame as its end** (`wf-trace-upstream` or `wf-trace-downstream` on the
  frame). Until now such an edge had no end on that side, and a frame that
  holds no node faded with the rest. What the frame holds fades as anywhere:
  the frame is where the edge ends, not a container reached whole. A group's
  frame has no trace colour of its own, so what shows is that it does not
  fade.

- **`auto` chooses the layout engine by what a layout is estimated to take**,
  not by 150 nodes or 400 edges. A graph goes to the Java ELK server when
  elkjs is estimated to need more than a second for it (`AUTO_ELKJS_BUDGET_MS`),
  and stays on elkjs otherwise. Size said little: of two graphs of 150 nodes
  on the default preset, elkjs laid one out in 0.7 s and the other in 21 s,
  with the host waiting, and both stayed on elkjs (the server takes 0.2 s
  and 2.5 s). The engines lay a graph out alike, so the diagram does not
  show which one took it. A diagram elkjs lays out within the second stays
  on it as before, and a graph another algorithm than the layered one lays
  out, which the estimate does not cost, still goes to the server past 150
  nodes. Every layout logs its estimate beside the time it took
  (`[dialogram layout] elkjs: 40 nodes, 110 edges in 229 ms (estimated
  228 ms)`).
- **elkjs takes no layout it would hold the host for: such a graph is the
  ELK server's alone.** elkjs runs on the extension host's thread. A graph
  the server could not finish in two minutes, or one opened without Java,
  went to elkjs and held every diagram, and the host, for many times that:
  one function of 6,172 nodes in mlir-viewer was still on elkjs after 35
  minutes. Whoever was to lay a graph out, elkjs now takes it only when it is
  estimated to finish within a minute (`ELKJS_BUDGET_MS`), whatever the
  server's timeout. That holds for a server that timed out or failed, for one
  that is not running (no Java, no jar), and with `layout.engine` set to
  `elkjs`, where the switch now stands before elkjs too and starts no server.
  Past the estimate the layout fails with a `LayoutRefusedError`, and the
  diagram says on its status line that it was not laid out, why the server
  did not lay it out, and what elkjs would have taken. A diagram that was
  never laid out stays so, with that line. A Free Ports layout is refused at
  its probe, so the server is asked once. A server that cannot start says
  what it failed on (`ElkServerProcess.failure`): a `java` that is not there
  could not be run, with the error of the system, and one that ends at once
  (a Java before 17, an option it does not know) exited, with the line that
  names the error, where both were reported as a server slow to start. A
  graph of another algorithm than layered has no estimate, and is not
  refused by this rule.

- **A server a layout timed out on is ended.** A layout that ran past its
  time cannot be taken back from the ELK server, which stayed on it with
  nobody waiting: a core and a gigabyte of heap, for minutes on a graph of
  thousands of nodes, while the next layouts queued behind it. A server that
  had a minute or more for the layout (`ELK_SERVER_STUCK_MS`) is retired, as
  one that overflowed its stack is. It answers what else it was asked and is
  then ended, and the next layout starts another. With a shorter timeout the
  server is left to finish, so that a JVM is not ended at every layout. An
  answer that arrived while the host was busy is read before the timeout is
  called.

- **The status line is read without the pointer.** What the server says of
  a diagram (a `StatusAction`: a layout that was refused, one that was run
  roughly) was an icon in the top left corner, under the controls of a
  product, with its words shown only under the pointer. A warning or an
  error is now a line at the bottom left of the canvas, over the crumbs, in
  the look of the loading pill, with the words in it. It keeps clear of the
  property panel and of an open outline panel, goes to the top left while
  the chat card is shown, and a fit keeps the drawing clear of it. GLSP's
  own progress in the same place ("Model loading in progress") is not
  drawn: the loading indicator tells it. The note of a rough layout is a
  warning now, so that it is on the line. The rules are `status-line.css`,
  which a product with a stylesheet of its own imports alone.

- **A layout that fails leaves the diagram as it was.** The layout commands
  clear every edge route before ELK is asked, and Untangled and Free Ports
  move the ports first. A layout that then failed, for any reason, left the
  edges as straight lines and the ports in their new order, and the next
  save kept them. The routes (`layoutFromClearedRoutes`) and the ports are
  now put back, and the options a layout command sets for its own run are
  taken off the nodes again in every command (the boundary-flow and
  serpentine ones left them on).

- **The palette's loupe opens find**, not GLSP's field. That field
  filtered the tools and the lines of the view options, and said "No
  results found." when it matched neither. The text of find filters the
  tools alone, and the view options stay whole while it is open: what it
  finds is nodes, and it says itself what it matched.
- **Command ids a product does not have.** `runWorkflow`, `stopWorkflow`,
  `setAgentToolConfig`, `getAgentToolConfig` and `createNewContainer` are
  optional in `DiagramCommandIds`: only a sidecar product registers them, and
  its `SidecarProfileCommandIds` still has them all. A profile built on
  `@dialogram/extension-core` alone leaves them out. A product that reads one
  from a `DiagramProfile` now gets `string | undefined` and checks for it
  (none of the products in this tree reads them).

- **A first view that shows the whole drawing.** A profile that names no
  `clientBehavior.initialView` now opens a view fitted clear of the overlays,
  no larger than drawn (nor than `fitMaxZoom`), instead of centred at zoom 1:
  a drawing that fits at zoom 1 still opens at zoom 1, and a larger one is
  made smaller until it fits instead of being cut at both sides. `'center'`
  keeps the old first view, and `'fit'` still magnifies a small drawing.
- **The palette opens minimized.** GLSP opened it over the drawing at every
  show. It now opens minimized until the reader opens it, and then as the
  reader last left it, in any diagram of the product (kept in the webview's
  storage under `<settingsNamespace>.palette`, as the view options'
  headings are).
- **The chat's agent starts when the chat is first used.** Each editor's
  chat panel started its profile's agent at its handshake, whether or not
  the chat was used: a product with two profiles kept two agents (an ACP
  process and its server each, some 400 MB together) from its first editors
  on, until the window closed. The agent now starts at the chat's first use:
  a message sent, a chat made or opened from the list, a chat deleted (so
  the agent's copy goes too), Diagnose Connection. Until then the panel
  reads "Not started", and the first use shows "Connecting…". Once the
  profile's last editor has closed and no turn has run for 30 s, the agent
  is stopped; the next use starts it again, and each chat is loaded into it
  again when it is next opened or written to, as after a reload. An editor
  opened within the 30 s keeps it. A change of the connector setting starts
  no agent before the first use. `DiagramChatConfig.agentStart: 'eager'`
  (the toolkit's `chat.agentStart`) keeps the start at the handshake, and the
  agent until the window closes.

- **One elkjs in the platform, and no source maps in the Dialogram VSIX.**
  GLSP's ELK layout module asked for elkjs by a range of its own
  (`^0.10.1`), and npm gave it a copy of its own (0.10.2) beside the 0.10.0
  the platform pins to match the ELK server jar. The root `overrides` now pin
  0.10.0 for both, and `elkjs-one-copy.test.ts` holds the install to one
  copy. The two releases lay out the parity graphs and random port graphs
  of up to 300 nodes alike, node for node and route for route. The
  extension's `.vscodeignore` leaves out `**/*.map`: nothing in VS Code
  reads them from an installed extension. `platform.cjs` goes from 13.3 MB
  to 9.9 MB, and the VSIX from 7.58 MB to 3.00 MB (39.7 MB to 15.5 MB
  unpacked, 18 files to 16).

### Fixed

- **A run stopped at a person's request is a stopped run in the run
  history.** The history said Failed for it, whether a press of Stop (with
  stages or without) or the window's close had stopped it, since a tool
  records a run it was asked to stop as a run that ended on an error. The
  run driver now records each run it sent a stop's signal to, at the
  signal, in the run output folder
  (`dialogram-run-stops.jsonl`, `RUN_STOPS_FILE` of `@dialogram/shared`),
  and the history says Stopped for such a run. A record names the run by its
  file, the time the driver started it, its workflow and its id; a run a
  press signalled that then finished or failed by itself gets a second
  record that says so, and stays Done or Failed. The driver names its run:
  it makes the run's id before the run starts and gives it to the command
  line (the runtime's `--run-id`, `runId` of what a product's `cliRunArgs`
  receives), so that the run is the one whose files carry that id and no
  other run of the same file (from a terminal, or another window) is ever
  taken for it, in a record, in the live files taken away, or as the run
  whose folder a failure or a stop names. An id the person gives one run
  among the arguments for that run, by the same flag, is the run's, and the
  driver's is left off the line. A tool that writes another id in place of
  the one given is followed by the id its live file wrote, settled at the
  run's end; a run is never listed under an id no file of a run carried. A
  run stopped once and then killed by something other than the driver,
  with no entry of its own, is listed by its records as Failed. The id is
  the start time in UTC and 64 random bits, twice the random digits of a
  tool's own ids, so it is never one a tool makes and two windows never
  draw the same; a resumed run gets a new one. A product whose command line
  names no id leaves the driver to learn
  it once, from the live file of a run of the same file that started at or
  after the driver started it; a record written before the id was known is
  followed by one that names it. The driver and the history tell a file
  by its real path, through a symlinked folder and without case on Windows
  and macOS. A record with no id matches by the
  run's start between the driver's start of it and the stop, with no time
  before. The history reads the records once a read, and the file is made
  small again past 512 KiB (one record a run, the 1000 runs stopped last);
  a record goes on a line of its own after one cut short. The record is
  the platform's own: the tool writes and reads none of it. A stop that
  comes before the run has made its output folder makes the folder for the
  record, where the run's command line names it; a run not told the folder
  writes no history there, and gets neither. A stopped run of which the
  tool wrote no entry (killed, or ended by a signal it does not catch) is
  listed by its record, as Stopped, under the workflow its records name and
  no other. A press and a run's end write by asynchronous calls, the window's
  close alone by synchronous ones. The records are kept in the folder the
  run writes to, a product's base (`runOutputBase`) included, and the
  history reads each run by the records of its own folder when it lists the
  runs of the base's folder and of the file's own. A stopped run's steps
  are offered to be resumed from the history as before.
- **A run that ended without taking away its live files is not listed as
  Live.** A run killed (the last press of a stop by stages, or a stop with
  no stages that the tool does not catch) never takes away its live files,
  and the history listed it as Live, and the diagram glowed, for as long as
  the files stayed. The driver takes them away once the run's process has
  ended (the tool's context file among them), only those that name the
  run's id.
- **A stop by stages leaves no notification behind.** Each press showed a
  notification of its own, with the next press as its button, and VS Code
  closes none an extension has shown: it stayed, on screen or in the
  notification centre, after the stop was over and after the run had ended,
  its button pressing a stage of a run that no longer existed. The run's
  progress notification, which ends with the run, says the stop and the next
  press, as the diagram's Stop does, and names the stop command by its title
  in the palette, where the next press is when the diagram is closed. A
  press that finds the run ended says so in a notification that closes by
  itself after a few seconds, with no stage of the stop or without. So do
  the other words a press of Stop or a start said in a notification that
  stayed, about a run that is over, absent or soon over: "No workflow run is
  currently active.", "A workflow run is already active" and "A run is
  waiting for its inputs". "Stop requested for workflow run." is now the
  run's progress (`stopping (SIGTERM sent)`).
- **Nothing lies over the frame of an `if` or a loop, or over a node
  whose picture grew it.** An edge with no saved route (a connection an
  edit added) was drawn slanted from port to port until one of its ends
  moved: every edge a record does not route is now routed once the client
  has measured, in the one write of the record that load makes, and a view
  showing its fallback's layout routes it without writing. A top-level node
  dropped onto an open frame is refused, as a drop out of an arm is. A
  record that already holds a node over a frame (a drop an earlier version
  took) opens with the node at the nearest free place beside the frame,
  its edges routed again, and the record written with it. A frame that a
  member's drop grows moves what it would cover to the nearest free place
  beside it, at the top level and in an arm, and the drop saves where it
  went. A node whose picture arrives during a run grows where it stands; a
  growth over a neighbour is now answered as a node that opens is
  (`toggleLayout`): the view is laid out again and saved, or, making room,
  the nodes stacked under it move down and those beside it move right by
  what it grew, and the record is written; a later opening that grows it
  again moves nothing and writes nothing. A member at the top or left of
  its arm could not be dragged sideways: GLSP's grid rounded its place into
  the arm's padding (32 and 8, off the 10-pixel grid) and the restrictor
  refused the whole drag; the grid now stops at a container's padding
  (`ContainedGridSnapper`). The routing of the edges a record does not
  route changes no route it holds, one that shares a port with the new
  edge included: only an edge crossing a node the load moved out of a
  frame's way is routed again. A group's pins are put back where the
  routes the record holds end (a pin whose piece inside has no route, from
  the edge outside), and a group with a route leaving on the right is as
  wide as that route says, not as its left inset mirrored. A selection
  moved by the arrow keys moves as one, checked against what stays, each
  node in its own container, and is refused whole, across arms too; a node
  whose frame is selected with it moves with the frame and keeps its place
  inside it. The record is no longer written again with the same bytes at
  each opening of a graph that has no saved route, and it keeps the last
  point of a route that ends half a pixel off its last bend. A member's
  drop draws its groups as the next opening draws them, and a member
  dropped past its arm's top no longer lands on the very place of another
  member (which made the record read as never placed). An undo or a redo
  of a move, a route or a layout writes the record as the diagram then
  draws it: before, the model went back and the record kept the undone
  places, which the next opening drew. A layout change is undone or redone
  only in the view it was made in, and only while that view's drawing is
  the one it was made on: in another instance of a nested workflow shown
  in place, or after the source changed on disk, an undo used to move
  whatever stood at the same place in the drawing and write that view a
  record, or throw; it now does nothing, says why in a warning, and stays
  the change to undo, which acts once its view is shown again. A move in a
  view shown on its fallback's layout writes the whole drawing, not the
  moved node alone. The routes the diagram asks for again once a drop has
  landed, when they change nothing, are no longer an undo of their own.

- **The frames of an `if` and a loop are laid out round what they hold,
  and drawn as a container is.** A member listed after its `if` or loop
  was left outside the frame, where the frame was then drawn over it; the
  members now go in their arm whatever the order, and a node two scopes
  list goes in the first arm only (the diagram did not open: a duplicate
  id). ELK was told no size for a frame and laid an empty one out as a 40
  by 58 box, which a saved layout then drew at 260 by 160 over the next
  node; it is now told the size the frame is drawn at
  (`elk.nodeSize.minimum`, `elk.padding`), and none of the room of the
  names drawn inside it, so that a layout after the client has measured
  the names is the layout made before. A frame is drawn with the
  container's own classes and rules (`workflow-node-group`, `group-body`,
  `group-header`, `group-frame`, `group-label`): a tinted body, a 24 pixel
  band with the title on one line as written (`loop: xs`, `if: x > 0`),
  a border over both. Its ports are the container's pins (an 8 pixel dot
  on the border, inputs on the left and outputs on the right), each with
  its name inside the frame over its wire; under them its arms, `then`
  over `else`, each a titled container of its own; a loop's body is the
  loop's frame, its members alone. An output of the frame that only nodes
  inside it take (a loop's `item` that its body takes) faces inward: it
  sits on the left border under the other pins, its name inside, and its
  edges run down a lane right of the names into the arms. An edge that
  crosses a frame's or an arm's border has the container's dot there. An
  `if` or a loop that holds no node is drawn closed, as a node, with its
  condition or what it runs over under its name, and its ports on its
  sides, none facing inward. After a layout, each
  frame is sized from where its members are, innermost first
  (`settleStructureFrames`), and an edge with an end in a frame or on its
  pins is routed again round the nodes and the bands onto those pins. When
  a saved layout is opened again, rebuilt for a changed view option, or
  refreshed by a run, the frames are sized the same way from the saved
  places, and the saved routes are put back onto their pins as any saved
  route is: one squared onto a pin that moved since, between two pins
  nearer than its two stubs, without the stair it took, and one whose pins
  did not move as it was saved, a stair drawn in it included; the drawing
  is the one the layout made. A node
  dragged inside its arm keeps the place it was dragged to, and its
  arm-mates theirs. As with a group, a member is stopped at its arm's
  padding while it is dragged (the limit the server puts a member back
  to, given to the client as the arm's `elk.padding`), and on the drop
  its arm and frame grow or shrink round their members at once, their
  right-hand pins on the new edge, as the next opening draws them; a node
  put in an arm's band or padding otherwise (an earlier record) is put at
  the arm's edge alone, and no other node moves. A click inside a frame
  no longer grows its ports' circles: the frames were declared resizable,
  so the click was taken for the start of a resize, and the client's
  measure of each port (its circle with its name) was applied as its size.
  The frames are no longer resizable, and the client keeps the size and
  place the server gives any port. A layout record saved for the frames
  as an earlier version drew them (a frame's first arm not at the frame's
  top padding, or the arm of an `if` or a loop now drawn closed placed by
  a record that places no node the graph no longer has) is laid out
  again whole when it is opened, as a record that misses a node is; an
  edit that adds no node keeps the arrangement, and a record of a diagram
  with no `if` or loop is not read for it.

- **A saved route whose port moved is drawn square again.** A layout
  record keeps each edge's points; when a port then sat elsewhere (a port
  added before it on its node, a node whose picture grew or was turned
  off), the route was put back with its end moved to the port and drawn
  slanted, a two-point route always. Now the end segment a moved port
  left slanted (more than half a pixel off both axes) is replaced by a
  jog that leaves or enters the port along the side it faces (out, across
  and back in when the other end is behind it): the first segment when
  the source's port moved, the last when the target's did, and every
  other segment and bend kept as saved, a slanted one included. The bend
  next to a moved end is carried along its own line to the port's new
  height where the end segment was straight, as it was before. A route
  whose ports did not move is put back as saved, byte for byte, and the
  repair is not written to the record at the opening; the next save the
  person makes writes it. The repair does not look at other nodes: a jog
  can cross one that stands between the two ends, until the next Layout
  Diagram.
- **Closing the window sends a run stopped by stages its first signal.**
  It sent nothing: the extension host closes a run's output channel before
  it deactivates the extension, and the stop wrote its line to that channel
  before it sent the signal, so the write threw `Channel has been closed`
  and the run went on to its end with no one reading it. The signal is now
  the first thing a stop does, at the window's close and at a press of Stop
  alike; a line, a notification, a progress report or a diagram event that
  cannot be given afterwards is left out, and what the run driver releases
  at its end is released apart, so that nothing that throws costs another.
  Reloading the window, quitting VS Code, restarting the extensions and
  removing the workspace's first folder do the same. The host does not wait
  for the run: the tool stops by itself, with its output pipes closed. A
  product that gives no `runStop` is sent nothing at the close, as before.
- **The MCP tool `modify-nodes` no longer answers a rename with an error.**
  It renamed the node in the source, then the MCP SDK refused its text
  answer ("Output validation error: Tool modify-nodes has an output schema
  but no structured content was provided"), and an agent read a failed
  rename. Like `create-nodes`, `create-edges` and `delete-elements`, it now
  declares no output schema, and a test holds the four to it.
- **The chat's model picker names the model the chat is on.** Told none, it
  showed the first model of the agent's list: a chat on a local model read as
  a hosted one. It shows now the model the agent names for the chat, in its
  answer to `session/new`, `session/load` or a change of option, or in a
  `config_option_update` (`chat.sessionCreated` and `chat.providerChanged`
  carry it), and "Default model" while it has named none. Choosing a model
  works as before.
- **An edit its producer writes on disk stays undoable after the saves of its
  undo and redo change the text**, with `ReversibleWorkspaceEditCommand` and
  `ReversibleMultiWorkspaceEditCommand`, as for an edit made in the editor
  (below): what such a save adds (a final newline, a format) no longer makes
  the next redo or undo refuse. After a save that changed the text in a way
  no save of the edit's own text was seen to, a text editor's say, undo
  still refuses, and says so.
- **An edit its producer writes on disk keeps its undo when VS Code refuses
  the edit applied after the write**, as it does when the editor has read the
  file again first: the edit is undone and redone from the file. Its undo did
  nothing, in silence; with somebody's text in the file since, it refuses,
  and says so.
- **An undo or redo that cannot be made says so.** One VS Code refuses to
  apply ("Cannot undo '…': VS Code refused the edit."), and the undo of a
  several-file edit, none written by its producer, that VS Code refused when
  it was made, or that named files with no edit: each did nothing in silence. Such a several-file edit stays the
  edit to undo, and the edits below it out of undo's reach, as before.
- **A profile command with one of GLSP's own ids is refused at once.** GLSP
  registers `<key>.fit`, `.center`, `.layout`, `.selectAll` and
  `.exportAsSVG` for a profile's diagrams, so a profile whose `commands`
  held one of them failed half way through its activation, with VS Code's
  "command already exists". The activation now refuses it before it creates
  or registers anything, with a sentence that names the profile, the member
  of `commands`, the id, and that the id is GLSP's own. The deprecated
  members, which nothing registers, are not checked, and a profile with
  none of these ids activates as before.
- **The READMEs and doc comments say what the code does**: 22 command ids
  (three of them deprecated), 21 edit-operation handlers, Node 22 for
  development, five neutrality gates, one sidecar process per request, a
  library-mode product that installs the packages from npm, the API
  version, the `exports` map through which `stock-starter` resolves, and
  the one element a page needs for the client.
- **An edit made in the editor stays undoable after its save changes the
  text.** A final newline added on save, or format on save, made every undo
  of that edit refuse ("the document changed outside the diagram"). Undo and
  redo of `ReversibleWorkspaceEditCommand` compare now with the text the
  save wrote, read from the file the moment VS Code says it is saved: an
  edit made meanwhile, through another tab on the file say, or a letter
  typed while the save was being prepared, is not taken for the save's. The
  save is the command's own or the product's in `afterApply('execute')`,
  which returns its promise. An edit somebody makes after the save still
  makes undo refuse, and what a producer writes on disk itself is undone as
  before.
- **Undo of an edit made in the editor keeps what came while it was
  computed.** The text undo puts back was read before the command worked out
  its edit (and asked its question), so what was typed or edited in another
  tab meanwhile went with the undo. It is read right before the edit is
  applied now.
- **VS Code's own undo of a diagram's edit is saved, and the diagram's
  history follows.** Edit > Undo knows the edits a diagram makes in the
  editor: it changed the drawing and not the file, nothing said so, and the
  diagram's next undo refused. Where a diagram shows the file, the undo (or
  redo) of such an edit is saved now, and the edit moves to the other side
  of the history of the diagram that made it. What a reader typed in a text
  editor of the file and undoes there is left unsaved, as before.
- **An edit VS Code refuses leaves no entry to undo.** It left one that did
  nothing and kept those below it from being undone. It is said now:
  "Cannot do '…': VS Code refused the edit."
- **Undo and redo typed in a text field stay in the field.** Ctrl+Z, Ctrl+Y
  and Ctrl+Shift+Z (and with Cmd) pressed in the chat, the property panel
  or a field of a product's own undid the diagram's last edit: the page's
  script of VS Code takes them from the window and sends them to the host.
  They end at the document now while the focus is in a field that can be
  typed in, in every page `createDiagramContainer` makes, and the browser
  undoes in the field. A listener of the page on the way there hears them
  as before, as does the host for every other key and with the focus on the
  canvas.
- **No Layout entry in the menu of a canvas that has no node.** None of the
  layouts does anything there: an empty graph, or one a product's surface
  draws. The rest of that menu stays.

- **A node can be created where the sidecar answers in the v2 shape.** The
  probe before a node is created read `getCapabilities` in the legacy
  nested shape only (`diagnostic.capabilities.supportedOps`, prefixed
  names). A sidecar that answers in the v2 flat shape
  (`diagnostic.supportedOps`, bare names), as ndf-sidecar does, had every
  create refused as an invalid capabilities response, from the palette and
  from the chat ("created 0 node(s)"). The probe reads either shape now,
  through `parseCapabilitiesDiagnostic`, and compares canonical names
  (`canonicalSidecarOp`, exported). A sidecar that sends both, as
  hdl-sidecar does, is read from both lists: the parser took the flat one
  alone when it was there, so an op only the nested one named was hidden
  from every reader. An entry that is not a string is no op, where the
  parser made a name of it.

- **The capabilities of the sidecar are asked once, not before every
  create.** The probe before a node is created started a sidecar each
  time. It now shares the answer that the other edits keep for the
  session, under the sidecar command: another command is asked anew. The
  answer is forgotten when an op fails, and a create is never refused on
  the word of an old answer: the sidecar is asked again first, so an
  update of it counts at once. An ask that got no answer is no longer kept
  by `getSidecarCapabilities` either.

- **Only the prefix of the product is stripped from the name of a sidecar
  op.** Any word before a dot was, so `view.createNode` counted as
  `createNode`. The prefixes are `sidecarOperationPrefix` and
  `acceptedOperationPrefixes`.

- **A run from the diagram goes to the run folder of its workspace
  folder.** The run driver read the run-output setting without the file,
  so the value of a folder in a workspace of several was ignored, while
  the live overlay and the history looked for the run there.

- **A failed load of the platform is one message.** With the platform
  loaded on first use (`@dialogram/extension-core/lazy`), a command of the
  palette that started a load that failed showed the message of the
  product and, over it, the error dialog of VS Code for a failed command.
  The command now ends without a result, and a command run after the
  failure shows the message again. The reason stays in the log of the
  extension host, and `load()` of the handle still fails with it.

- **The question of a running agent has one type.** `RunQuestion` of the
  toolkit allowed `null` for `context` and `choices`, and
  `DiagramRunQuestion` of the API did not, so a product built with
  `strictNullChecks` could not hand its profile on. What the runtime sends
  as `null` is left out. The consumer smoke test checks types with
  `strictNullChecks` now.

- **A class in a hidden folder is no type the picker offers.** The scan of
  a project for the types of a kind read every folder but a named few, so
  a class a product keeps in a folder of its own (a template under
  `.<product>/`, say) was offered as an existing type, which the file
  cannot name. Hidden folders are skipped, as every other scan of the
  toolkit skips them.

- **What one product starts is its own, when several run on one platform.**
  Products on the Dialogram extension share one copy of the platform, and
  five things were shared through it. Each is now kept per product.
  - Its Java ELK servers: a product that ends stops the processes only it
    used. Before, any product that ended stopped the ELK servers of every
    product (`disposeElkServers(owner)`; without an owner, all, as before).
    A process a caller asked for without an owner stops only with that
    call, since that caller may still use it.
  - Its pending layout saves: a product that ends writes its own and those
    of services made without an owner, not those of every product
    (`flushLayoutPersistence(owner)`).
  - Its Problems collection: `<key>-graph`, made per product and taken away
    when the product ends, instead of one `workflow-graph` for all
    (`createWorkflowGlspVscodeServer({ diagnosticCollection })`; absent,
    `workflow-graph`). A product with a copy of the platform of its own
    made a second `workflow-graph`, which VS Code warns about. A product
    that makes its diagram server itself names its own collection.
  - The types the create-node picker finds in the files of a project: two
    products that read one folder (two Python products in one workspace)
    no longer get the list the other read first.
  - The opencode a chat starts: `<ns>.chat.opencodePath` is read by the
    chat of that product as its agent starts. It is no longer written into
    `WORKFLOW_OPENCODE_PATH` of the process, where it was the opencode of
    the chat of every product. The variable, set in the environment VS Code
    starts in, is still read after the setting.
  The products need no change.
- **The view follows an edit that moves the drawing out of sight.** An
  agent's edit through the diagram tools lays the whole view out again, and
  the drawing grows; the view kept its scroll and zoom, so the node added,
  or one the reader was looking at, landed past the edge of the canvas.
  When a model replaces the one drawn in the same view, the view now keeps
  in sight the nodes the reader saw (their middle in sight), wherever they
  went, and what the model adds (a node, both ends of an edge). It pans
  just far enough, a
  margin inside the part of the canvas no overlay covers, and zooms out
  only when that does not fit, never in and no further than the zoom the
  nodes' names are drawn at. Past that it brings in what was added alone,
  else the added node nearest the view, else (nothing added) the middle of
  what was seen. All in sight already, nothing moves. Not followed: the
  first view, a view navigated to, a toggle's answer (its anchor keeps the
  node pressed under the pointer), and the nodes the reader moved or
  resized, with those that hold them, up to the model that answers the move
  (`view-follow.ts`, `ViewFollow`). The base module now binds the update
  command, so every product follows, not only those that load the toggles.
- **The diagram could open on a helper unit where a name only looked
  bound.** Who calls whom in a Python file (`python-calls.ts`) counted a call
  out whenever the caller bound the name anywhere in its definition: a
  comprehension's or a lambda's own name, a nested function's parameter or a
  class attribute hid a call made beside it, and a call in the unit's own
  decorator or default counted as the unit's. A call now counts in the scope
  Python gives it, as the runtime counts it (huawei-csl/wfpy#108): a name
  hides a call in its own scope and in the functions inside it, a class's
  names do not reach its methods, and decorators and defaults are read where
  the definition is. A call by a name the module gives a unit
  (`short = helper`) calls the unit, and a function defined under an `if`,
  `try` or `with` at the module's top is followed too.
- **An agent asked to edit its chat's file answered that it had no session
  for it.** The diagram tools' `session-info` listed each session as an id
  and a diagram type, its file only in the structured part, which an agent's
  client need not show the model; with another diagram open, or a diagram
  type named after another language than the file's, the agent could not tell
  which session drew its file. Each line now names the file
  (`- <sessionId>: <path> (<type>, read-only, dirty)`), and the chat's
  tool hint names the chat's own file as the one to act on.
- **A file opens on its entry unit, not the helper it calls.** A file that
  writes a helper unit before the unit calling it opened on the helper,
  the first, while a run of the file takes the entry: the run showed on a
  diagram of something else. The default is now the file's only entry
  (the unit no other of its own calls), as a run takes it, then the unit
  named as the file, then the first. `GraphSourceAnalysis.pickDefaultWorkflowName`
  takes the entries as an optional third argument. Who calls whom is read
  as the runtime counts it: a bare call in the unit's own block, or in a
  plain function of the file it calls, not `obj.name(...)`, not a name the
  unit binds itself, and not code written after the unit.
- **The chat's agent names an edge by its ends.** Listing the diagram's
  elements, it saw each edge as an id and a type (the model has no label
  for an edge), and could delete one only by dumping the model for its id.
  An edge is now labelled with its ends as `create-edges` takes them,
  `splitter.Out -> joiner.In` (a diagram port by its name alone, a
  transition by its states), and `delete-elements` takes an edge by that
  name, as it takes a node by its name. A name several edges share (views
  of two instances) is answered with their ids.
- **An edge offers Open only for a file.** A run's last token on a wire is
  the value itself when it is text (wfpy keeps a string as it is), and the
  edge offered Open for it all the same: 'plan' was opened as a file that
  does not exist. Open is now offered for a token that is a `file:` or web
  link or an absolute path, and not for one that reads as a sentence ('/plan
  the next step', 'C:/ is full') (`openableTokenPath`). The tooltip still
  shows any token.
  The URI it opens is a real one for a Windows drive (`file:///C:/...`) and
  a UNC share (`file://server/share/...`), which came out as `C:%5C...`,
  and a `#` or `?` in a name stays in the name.
- **The running-agents bar shows an agent's outputs, not their JSON.** An
  agent answers with its outputs object, and the bar showed it as streamed:
  `{"outputs": {...}}`. Once the agent is done it is read as the chat
  reads it, one heading per port (`formatAgentOutputs`), from its top.
- **No run token in the logs, nor the stream's breadcrumbs in the run's
  output.** The event stream's log wrote its URL with the run's bearer
  token (`?token=`), and the run driver copied every line of it into the
  run's output, among what the run printed. The token is written `***`
  (`urlForLog`), and the stream's breadcrumbs go to the host log only. A
  failure (a connection refused, an answer that is not 200) is still shown
  in the run's output, once while the stream is down (`streamLogKind`).
- **A renamed node keeps the routes of its edges.** The layout keeps an
  edge's route under the names of its two ends (`from|outPort|to|inPort`),
  and a rename moved the node's position but not those routes. On the next
  load the edges of the renamed node had no route and were drawn straight
  (an edge without a saved route is left so: it may have been cleared on
  purpose). `renameNode` now renames the node at either end of every route
  key, its position and its open bundles, also for a node that has routes
  but no saved position. A key that is an AST path alone names no node and
  is left as it is, and so are the routes when either name is `boundary`,
  the spelling of a boundary end. The rename is an edit of the layout file
  as it stands, in one serialized write: it no longer drops a save of
  another network of the same file that was waiting on its debounce.
- **No "Could not retrieve element" toast after the file changes under a
  node.** GLSP starts every reload again at model revision 0, so a bounds
  report measured on the model before a reload (late, or one of two
  reloads in quick succession) passed as a measurement of the new one. Its
  sizes were applied to the elements both models have, it counted as a
  settling pass, and it named elements the new model has not (a node the
  file no longer has, its header). GLSP's `index.get` threw on those, and
  the error reached the user as a toast ("Could not retrieve element with
  id: 'translate_label_name_header'"). A reload now counts on from the
  model before it, so such a report is turned away by its revision. An id
  the model has not is passed over wherever the server looks up one the
  client sent (bounds, alignments, routes, the edge check, a copy).
- **Nodes no longer vanish when the diagram is drawn anew.** Each model set
  (a reload, every step of a run's overlay: its start, each agent's end, its
  end; an edit of the agent chat) left every node out of its first render
  and kept the wires, for 20 ms to 250 ms, once 3.9 s: the new root's canvas
  is not measured (-1 × -1) until Sprotty measures it after that render,
  and `isVisible` held each node against it. A node is now held against
  the canvas the root before it was drawn on until the new one is measured
  (`canvasInSight`, `shapeInView`), and so is a wire; an editor's first
  model, against the empty model it starts with, if that was measured.
  With no canvas ever measured a node is left out as before, so a large
  graph's first render draws nothing; with one measured at 0 × 0 (a
  webview measured while hidden) it is drawn, as a wire is. A product's
  own node view culls the same way with `shapeInView(node, context)` in
  place of `this.isVisible(node, context)`.
- **The chat's model list can be opened before a first message.** Since the
  agent starts at the chat's first use, the list held only "Default model"
  until a message was sent, so a model (and its provider) could not be
  chosen first. Opening the list is now a use: the agent starts
  ("Connecting…") and its models fill the list.
- **A second editor of a file follows the chat's agent.** A file open in two
  editors has two chat panels, and what the host said went to the one that
  had spoken last. So the other kept "Not started" and no model while the
  agent ran. The agent's status now goes to every panel of the file
  (`GlspChatTransport.sinkToEvery`, the fifth argument of `ChatRuntime`),
  and so does the reason of a start that failed. A panel that hears the
  agent is up asks for its models and the file's chats, as before. Such a
  question no longer makes it the panel replies go to
  (`asksOnlyForItself`), and its answer goes back to it (the `reply` of
  `handleMessage`): the answer to a message sent in one editor would have
  gone to the other. A permission the agent asks for, and an error of it,
  still go to one panel of a file.
- **Deleting a chat does not wait for the agent to start.** With the agent
  not running, a delete started it first, to delete its copy too, and waited
  for that start without a limit: one that never settled left the chat
  listed after "Delete", with nothing said. The chat now goes at once, and
  its copy in the agent goes when the agent is up: at the start the delete
  set off, or at the next one when that start failed or was cut short. The
  list of such copies is kept by the running extension host only.
- **The ELK server ends when the process that started it is gone.** The
  server is a JVM that listens on a socket, and it heard nothing of its
  host: one whose host was killed (an extension host that crashed or was
  ended by force) stayed for good, with its heap of up to several
  gigabytes. It is now started with `--end-with-stdin` and a pipe the host
  holds as its standard input (`elkServerStart`,
  `ELK_SERVER_ENDS_WITH_HOST`), and it ends when that pipe closes. The jar
  was built again under its name, `elk-server-0.3.0-all.jar`, so a product
  needs a rebuild and no change. A jar older than the flag ignores it and
  behaves as before. The pom now holds Guava to the version the jar was
  first built with: ELK asks for it by an open range, and a rebuild took
  the newest of the day.
- **The ELK server lays out deep graphs, and one it cannot is not waited
  for.** ELK's network simplex walks a graph by recursion, and on the
  megabyte a JVM gives a thread a warm server overflowed its stack on a deep
  graph of 10,000 nodes. The server catches that error, logs it and never
  answers, so the layout waited out its whole timeout (120 s) before it was
  refused or handed to elkjs. The server's threads now get a 64 MB stack
  (`ELK_SERVER_STACK`, unless `layout.javaOpts`, `JAVA_TOOL_OPTIONS` or
  `JDK_JAVA_OPTIONS` name one with `-Xss`), with which that graph lays out
  in five seconds and one of 20,000 nodes in ten. A server that still
  reports a stack overflow is retired: the next layout starts another, the
  old one answers what else it was asked (the layouts of other diagrams),
  and it is ended when the layouts that overflowed are all it has left
  (`ElkServerProcess.during`). Those fail at once (3 s on a stack made too
  small for the check) and say why: the status line and the log name the
  stack, and the JVM options that give more (`-Xmx2g -Xss256m`: the options
  of the settings replace the default heap too).
- **A flow symbol whose text is not a string.** A number in a depiction's
  `text`, `glyph`, `mark` or `to` (from a producer's JSON) is read as its
  digits, and any other value that is not a string counts as one not given.
  A number in `text` used to size the symbol and place its pins at NaN, and
  one in `to` threw.
- **"Beside" never opens over the diagram.** A reveal or an open with
  `beside: true` from a diagram whose group also held the text in a tab
  behind it opened the text in that group, over the diagram, since
  `openColumnFor` says "here" for a group that holds the file.
  `besideColumnFor` takes another group that shows the text, then the active
  group only when the text is its active tab, and else the group beside.

- **An agent whose turn failed is said failed in the Running agents bar.**
  Its card, its dot and its word are in the red of a failed node, and it
  stays failed when the run ends, where the end of the run made it done.
- **A firing of an agent that failed or was stopped is no longer shown
  done.** The end of an agent's firing (`agent.message.end`) was read as
  done whatever it said, so the Running agents bar and the chat's run view
  said done for a turn that ended in an error or a
  cancel. Its `outcome` now decides (`ended` done, `failed`, `stopped`);
  without one it knows, as an older run driver sends it, `stopReason`
  `error` is failed and `cancelled` stopped; where neither decides, an end
  that gives an error is failed and one that gives none is done. A failed
  firing is drawn in the red of a failed node, as the run
  overlay draws one; a stopped one, neither a success nor a failure, in the
  colour Stop has while a run is stopping. The first line of the error
  (`error`) with text on it is shown as text under the agent's name in the
  bar and in the chat, as a terminal would have left that line: without
  escape sequences or control characters, what follows a lone carriage
  return written over what came before it, and without the characters that
  turn the order of text around them (a right-to-left override). It is read
  by a screen reader, which hears the outcome in words, not only in colour.
  An error an end gives for a firing that ended well is not
  shown. The firing's number (`fire`) keeps an earlier firing's late end
  from standing for the one running, and a start that gives no number
  forgets the last one; a later firing of the node runs again and
  then shows its own outcome, and a run that starts again clears them. The
  chat's list of the run's agents, while it was shown, kept the label it
  first drew (`writer (streaming…)`) whatever came after: the list reads an
  option's label when the option's nodes change, and the label's text was
  changed in place; it now reads each new one. A
  firing still running when the run ends is left done after a run that
  ended well, or whose driver says no status, as before; after a run that
  failed or was stopped (`run.finished` with `status` `failed` or
  `stopped`), or a stream that closed before the run said it ended, it is
  left stopped: its own end never came, and it did not end well. Where the
  run's last event says no status, the platform's run driver tells how the
  run's process ended, as it read it (`run.process.ended`, with `status`
  `succeeded`, `failed` or `stopped`): its exit code, the Stop the person
  pressed, and after a stop by stages the record the run wrote. A firing the
  run's end left done is then left stopped when the process failed or was
  stopped. The driver tells it only of a run it started: a run followed from
  a terminal is not its child, and its exit is not known to it.
- **A node says the outcome of its firing when the firing ends, and a
  stopped firing is not drawn failed.** A node took its run state from the
  run's record only, and a record lists a firing that failed as active
  until the run ends: its node kept the running ring beside a card that
  said failed. The fold of the run's events now hands each firing that
  ended failed or stopped to the painter of the published states, which
  puts it on the one node of the view that is that firing's instance: the
  node itself, the member of an open node's frame that is it, or the
  closed node that holds it, found by the instance's path from the run's
  root and the view's own (`instanceNodeInView` of `@dialogram/shared`),
  each step by the name a node navigates as (`wf:entityInstanceName`, or
  its label where it has none), never by its id, never by a name found
  anywhere, and never on a boundary node. A view with
  no such path, or no such node, draws nothing. The outcome is an arg of
  its own on the node (`cal:firingOutcome`), and the node is drawn with it
  over every other run state it carries, the record's and the published
  states' alike, while it is on, and with them again, as they then are,
  once it is off (the agent fires again, a run starts): the painter takes
  nothing off and gives nothing back. Where the two disagree, the firing's
  end is drawn: it is that firing's own, and the bar and the chat beside
  the node say it. The overlay has a `stopped` state (the class
  `cal-node-stopped`, the arg `cal:isStopped`): the firing the run's stop
  interrupted, drawn dashed in the colour of a warning, the colour Stop
  takes while a run is stopping. A product reads the record's error to say
  whether its node is stopped (`recordedErrorStatus` of a sidecar profile,
  `GraphSourceAnalysis.overlayErrorStatus`); one that does not is drawn
  failed, as before. Each node says its name and its run state in an SVG
  title (`writer: failed`), which a screen reader reads and a hover shows.
- **The record's marks are placed by instance, not by name.** The server
  matched the instance an active entry or the error names, once it was
  under the view, against every node of the drawing by name: a member of an
  open node's frame and a boundary node of the same name took the mark,
  and the member the path meant was missed. An entry or an error with a
  path from the run's root is now placed as a firing's outcome is
  (`instanceNodeInView`); one with a name only, which cannot say which
  instance it means, is matched among the view's own nodes only, never a
  member of an open node's frame nor a boundary node.
- **After a window reload a node says what it said before.** A firing's end
  came from the run's events alone, and a reload forgets them: a node whose
  agent failed or was stopped was drawn after the reload as the record's
  error alone drew it, or not at all. A product can now say, from a run's
  record, the firings that did not end well (`recordedFiringOutcomes` of a
  sidecar profile, `GraphSourceAnalysis.overlayFiringOutcomes`, beside
  `recordedErrorStatus`): a list of `{ instancePath, status, error? }`, each
  by its instance path from the run's root, `status` `failed` or `stopped`.
  The server places each as a firing's end from the events is placed (the
  node, the member of an open node's frame, or the closed node that holds
  it; one match a level; never a boundary node), puts it on the node as
  `cal:recordedFiringOutcome`, and the client draws it as it draws a
  firing's end (`nodeRunState`, the new `firingOutcomeOf`). Where the events
  and the record disagree on a node, the events' word is drawn while the
  window has it, the record's once it has none. A run's start hides the
  record of an earlier run: the client puts the run the window last saw
  start on the root (`cal:liveRun`, its id where its start gave one), and a
  record draws its ends only when it is that run's (a run started with no
  id: once it is no longer going). No hook, a throw, an answer that is not a
  list, and each entry not of the shape give nothing; a record without the
  list draws what it drew before, the node its error names. The new
  `recordedFiringOutcomesOf` in `@dialogram/shared` is the check.
- **A new run is drawn after a step into a nested view and back.** Every
  navigation (a step into an instance, a crumb, the caller and workflow
  pickers) sent the run the view showed as the run asked for, though with no
  run asked for that is only the latest. The host keeps the run an editor
  asked for and adds it to every later request of that editor, a live run's
  refreshes included, so one step into a nested view and back kept the
  editor on the run shown then: the next run was not drawn, no node of it
  lit up, and the marks of the run before stayed on. The server now says
  when the run shown is the one asked for, or the past run of the instance
  the view is inside (`wf:selectedRunChosen` on the root), and a navigation
  carries only that run. The run picker and the trace stepper are as before.
- **A failed node says why, before a window reload and after it.** The
  error's line was shown only in the Running agents bar, which starts
  empty after a reload. A failed firing's node now says it in its title, the
  hover text a screen reader reads as the node's name: `writer: failed.` and
  then, on a line of its own, the error's first line with text as a terminal
  would have left it, cut to 160 characters with an ellipsis. It comes from
  the end event's `error` while the window has the run's events
  (`cal:firingError`), and from the record's entry's `error` after a reload
  (`cal:recordedFiringError`, put on by the server beside
  `cal:recordedFiringOutcome`); each goes with the end that is drawn, so a
  node whose word comes from the events says the events' reason or none. A
  stopped node says no reason, and a node with no error keeps
  `writer: failed`.
- **A run started in an editor on a chosen run is drawn.** An editor on a run
  the reader chose in the run picker kept asking for it: the host refreshed
  the editor with that run, and a run's own refreshes do not name one, so a
  run started there was drawn while it ran, and at its end the editor went
  back to the chosen run with the new run's ends drawn over that run's
  record. The start of a run of a file, as its events say it when it
  happens, now releases the run each editor of that file asked for, in the
  host (the editor's record and the file's recent requests) and in the bar,
  whose crumbs and pickers read the chosen run when they are used: the
  editor follows the run that started, and the picker still offers the
  earlier runs. A batch of events the host sends again to a diagram that
  opens is marked (`replay` on the execution overlay action) and releases
  nothing. A run of another file, or an editor of another file that shows
  this one in place, releases nothing; a step of the trace stepper chooses
  the run on screen as it did.
- **The floating button stack never leaves the view.** In a canvas shorter
  than its buttons (a webview under about 230 pixels, or less with a page's
  own docked pane) its top went above the view, and its top
  button over the palette's. It is now as high as the room between its bottom
  and the palette's button, one button at the least, and scrolls inside, as
  an outline does in a short view; its lowest buttons show first. It is
  clear of the palette's button in a canvas of 116 pixels and more, the
  least where one button and the palette's button both fit. It shows no
  scrollbar, which would move its buttons; while it scrolls, the edge that
  holds more fades and a wheel over its column scrolls it.
- **A diagram opened after a long run is not told the run still runs.** The
  replay window a webview is given when it opens keeps a run's oldest events,
  and a run that streamed more than it holds (256 events) lost its end: the
  diagram showed its agents as running. The end is now kept past the cap.

- **The diagram reads runs by the product's own setting key.** The server
  read the run-output folder from the setting `runOutputDir` whatever key
  the profile named (`runOutputDirSettingKey`), so for a product with
  another key the run driver wrote runs to one folder and the diagram read
  them from another. It now reads the profile's key.

### Security

- **The chat's tool servers answer the chat's agent alone.** The agent
  reaches a product's tools and the diagram's own over HTTP on a local
  port, which another program or account of the same machine can reach
  too, and a web page can send a request to. Each server now makes a
  random key as it starts, which the agent gets in the `headers` of the
  server's descriptor, as ACP carries them, and a request without it is
  refused before its body is read. The key of a product's tools is made
  for the file of each session and opens no other. A request that names
  an `Origin`, as a browser's does, or a host that is not this machine is
  refused even with the key, which is in no URL and no log. The chat's
  slash commands carry it as the agent does. A product needs no change,
  unless it calls the diagram's tools itself: it then sends the
  `mcpServerHeaders` that stand beside `mcpServerUrl` on the activation's
  handle.

- **Two advisories are gone from a product's install**, with GLSP 2.9.0:
  lodash 4.17.21, which `@eclipse-glsp/server` 2.7.0 pinned exactly
  (`_.template`, `_.unset`, `_.omit` and `_.pullAt`; GLSP dropped lodash in
  2.8.0), and `@hono/node-server` 1.19, through `@eclipse-glsp/server-mcp`
  2.7.0 (`serveStatic`; no 1.x has the fix, and `server-mcp` 2.9.0 asks for
  `^2.1.11`). `npm audit` of a product that installs the packages alone
  finds no vulnerability, where it found 10 (1 moderate, 9 high).

### Removed

- **opencode 1 is no longer supported: the chat needs opencode 2.** An
  opencode 1 serves its HTTP API on a local port of its own, without a
  password unless the environment sets one. The chat does not start one
  any more, and says so in its status, with the command it found and the
  setting that names another. An opencode under another name is known by
  the version it gives as it connects, and stopped before a session is
  made. Undo goes through opencode 2's `opencode api`, as before.

## [0.9.0] - 2026-11-30

What a product needs to draw its own diagrams and run its own code: its own
webview bundle on contribution points (what a double-click opens, the
property panel, the annotation wizard), a diagram surface the product draws,
symbols and buses, nodes opened in place, automata, views of an instance,
groups pinned or laid out in rows, the launcher, a product's host code
running its CLI as a run does (`runCli`), CLI variables from settings,
images in the chat and `/untangle`, and an Open Diagram button on a
product's own files alone; plus a first view that fits, a zoom range per
profile, a view the producer answers with shown as asked, and a loading
diagram that says what it is doing. (#109-#259)

The minor bump is a break: the API loses members (#127, #129), the stock
bundle no longer carries the agent workflow UI (#137) or the `@viewer`
opener (#141), and the server no longer answers agent discovery (#139). A
product still at 0.8 must fail its version check rather than run against
what it no longer has. **Consumers must raise
`EXPECTED_DIALOGRAM_API_VERSION` to `0.9.0`** in their `extension/main.ts`,
or the platform refuses to load for them.

### Removed

- **The two Reroute Edges entries of the context menu** ("Avoid Overlaps,
  Keep Nodes" and "Clear Routes Only", on a selection). Edges are routed by
  the layout and rerouted when a node moves or opens; the entries did
  neither well. The operations stay, for the moves and layouts that use
  them.
- **The `@viewer` double-click in the stock bundle.** Opening, diffing,
  opening with an editor or running a command on a `@viewer` task's last
  tokens, or opening the path it declares, is wfpy-ide's `NodeOpener` in its
  own bundle (endrix/wfpy-ide#29); the stock bundle binds no opener (#141).
  No other product emits `@viewer`. The double-click still opens a node's
  definition for every product, and the host still handles the
  `wf:viewer*` arguments of the actions.

- **Agent discovery and enrichment in the platform.** The server no longer
  scans `.wf/skills`, `.claude/skills`, `~/.claude/skills` and the
  `.claude/agents` directories when any product's diagram loads, no longer
  puts the skills and agent presets it found on the model's root
  (`wf:agentSkillsSnapshot`, `wf:claudeAgentsSnapshot`) or a skill status on
  `@agent` nodes, and no longer rebuilds the model a second time when that
  scan finds something. Its discovery requests and answers are gone with it
  (`dialogram.requestAgentSkills` / `requestClaudeAgents`,
  `dialogram.showAgentSkills` / `showClaudeAgents`, their handlers and the
  client's caches), as is the agent workflow UI's copy in the client
  (`agent-ui/`, `agentUiModule`, both unreleased). wfpy-ide asks its own
  host for skills and presets (endrix/wfpy-ide#26, #27). The
  `cal:agentSkillStatus` metadata key stays for now: wfpy-ide's Skill row
  still writes it.

- **The `@path` annotation editor and its wizard template.** No producer has
  a `@path` decorator: wfpy sets a workflow's tool search paths with
  `@config(path=[...])`. The property panel's editor never rendered, and the
  wizard's "external tool search paths" template wrote `@path(...)`, which the
  Python source cannot import. A `path` annotation a project defines itself
  still opens in the generic editor.
- **Agent and tool keys nothing reads**: `wf:toolSpec` on tool nodes (the
  external-actor flag stays), `cal:agentStateful` and its constant
  `WorkflowDiagramMetadata.AGENT_STATEFUL` (a removal from the shared API, for
  the next minor version), the never-called agent-metadata reset in the model
  storage, and the property panel's unused tab builder with its stylesheet
  rules, and its inline-Markdown renderer with the helper only it called.
- **Element types the model never emits**, with their client classes and
  views, server mappings, shape hints and layout branches: `node:proxy`, the
  two collapsed nodes, the if-branch, if-join, foreach-join and inline-if
  structure nodes, `edge:virtual`, `comp:ports` and `comp:port-row`; the
  metadata keys only they carried; the type guards that always answered
  false; the shared aliases, Origin helpers, sizing constants and CSS names
  nothing read.
- **Dead round-trips and aliases in the client**: the property panel's
  "Change referenced type" button and the toggle-grid action (no handler on
  either side), the pre-split back-compat module aliases, two unimported
  navigation files, a `wf:labelRole` read nothing writes, the
  `chat.sessionLoaded` case the host never sends, and 39 stylesheet selectors
  no view or template produces.
- **Unreached server code**: the serpentine layout's own edge router (its
  routes were always overwritten by the reroute that follows), the layout-key
  migration module, seven layout-persistence methods, the clipboard parser no
  paste reads, the "Stable, Experimental" reroute menu entry and its unread
  strategy flag, the ELK defaults the configurator always overrode, and the
  MCP persona option no caller set.

### Added

- A producer may answer a file that is one unit's view and nothing else with
  that view, asked or not, and say so in the document's `meta.view`. The view
  is then the one shown, as if it had been asked for: the root says it
  (`wf:view`), its layout is kept under the view's key, and an edit made in it
  names it. A view the request names is never replaced.
- A product's Open Diagram button can show on its own files alone, where
  several products share an extension. A profile's `sourceMarker(text, file)`
  says whether a file's text is the product's. The platform keeps the paths of
  the open files that pass in the context key `<key>.diagramSources`, asked as
  a file opens, a moment after its text changes and dropped when it closes, so
  the button's `when` clause reads `resourcePath in <key>.diagramSources`
  (with a second half, `... || resourceExtname == .ext &&
  !<key>.diagramSources ...`, a Dialogram older than the key shows the
  button on every file of the extension, as before; the README has the
  clause, without parentheses, which an older VS Code does not parse).
  Where the profile gives no `canOpenSource`, the marker decides that too.
  sidecar-toolkit passes `openability.predicate` as the marker, and writes
  one for a Python product from data, `openability.python: { packages,
  decorators }`: an import of one of its packages, and one of its decorators,
  bare, through the module or under another name.
- **A server can name the view its model is** (`VIEWPORT_KEY_ARG`, the
  root arg `wf:viewportKey`, in `@dialogram/shared`). The viewport of a
  model set again was kept only for a root that names its source and
  workflow, so on any other root every refresh was shown as a first view,
  centred or fitted again. On a root without them, models set with the same
  key (a non-empty string or a number) are one view, a nested workflow's
  instance path still telling its instances apart.

- **A profile can cap how far a fit zooms in** (`clientBehavior.fitMaxZoom`).
  The first view's fit (`initialView: 'fit'`), Fit and a surface's `reveal`
  with `fit` zoomed as far as the zoom range allowed, so a diagram of two
  small boxes opened magnified many times. With the cap they stop at it,
  also when no free area has room and the whole canvas is used. A fit that
  names its own `maxZoom` keeps it (`reveal` takes one too), the zoom limits
  win over both, and a cap that is not a positive, finite zoom is ignored
  with a warning.
- **A product's own card over the canvas can count for Fit** (`data-canvas-overlay`,
  `CANVAS_OVERLAY_ATTRIBUTE` from `@dialogram/diagram-client`). Fit and a
  surface's `reveal` keep the drawing clear of the platform's overlays (the
  palette, the outline, the chat card) and of nothing else, so a card a
  product draws there (mlir-viewer's outline) had the drawing fitted under
  it. An element with the mark is measured like the platform's overlays,
  and left out while it is `hidden`, not visible, or marked `"false"`. The
  mark is read when a fit runs, so the card goes on the page before the
  first view.
- **A profile can keep no layout record** (`storageOptions.keepLayoutRecord:
  false`). The platform writes `.layout/<file>.layout.json` beside every
  source it lays out, at the open with nothing moved, and the only way to
  stop it was `WORKFLOW_DIAGRAM_DISABLE_PERSISTENCE=1`, for the whole
  process: every product in the window with it. A read-only product whose
  files lie in folders it does not own now says so in its profile: each
  session's `LayoutPersistenceService` and the host's store of view options
  (`viewOptionsOfProfile`), both from the profile's options (a consumer
  module's own binding of the storage options does not change it, unlike
  the other options, since the two write the same file) write and read
  no record, and one already there is left as it is. Each diagram is laid
  out when it opens. The open bundles and held states are held in memory
  until the editor closes, the view options until the window does; the
  positions moved, the routes and the port orders are not, and a model
  asked for again (a view option marked `reload`, a change of the file, the
  view entered again) is laid out afresh. Another profile in the window
  keeps its own record; the variable still keeps none for any.
  `LayoutPersistenceService` takes it as `{ persist: false }`, beside the
  debounce. The sidecar toolkit forwards it from its input
  (`keepLayoutRecord`), as it forwards `headerWrap`. A Dialogram older than
  this ignores the option and keeps the record.
- **The property panel can show a view's own facts while nothing is
  selected** (`clientBehavior.viewFactsWhileNothingSelected: true`). A
  view's facts (`graph.meta.facts`) are drawn after a double click on the
  background, or by themselves over a surface that hears clicks; elsewhere
  the panel opens on "Select an element to view properties" and keeps the
  last element's content on a deselection. A product that asks has the
  panel show, for a view with facts, the view's name and facts from the
  first model on, with or without a surface, and again when a click on
  nothing clears a node's selection or a surface's. Not over a surface's
  selection the reader has just made, nor over a field that has the focus
  or holds text typed and not committed (by an Enter the field takes, or
  the change of a field marked `data-commits-on="change"`, as the
  producer's are; a search field holds nothing),
  nor for a selection the model took away (an edit renamed the element). The pin
  keeps the panel visible, as its button says, and keeps no content. Escape
  on a surface's selection shows the view's properties, as it did; no key
  clears a node's selection. A product that does not ask, and a view
  without facts, have the panel as it was.
- **The refresh command can enter a view** (`commands.refreshDiagramModel`
  with `{ sourceUri, workflowName, open: true }`). A view entered from a
  row that is the product's (`outline.activate`) by a refresh with a name
  was drawn and not recorded (a refresh never changes which view an editor
  shows), so the next save, or a tick of a view option marked `reload`,
  showed the file's default view again; and the open command, which records
  it, resolves its target as a text document first, which a source that is
  not text (a compressed file a product reads itself) is refused as, and
  takes the focus. With `open: true` the view named is entered as the open
  commands enter it in an editor that is open already: in the file's own
  editor (the one used last, of two), recorded in place of any view before,
  and the refreshes after it are of it; no text document is opened and the
  focus stays. The view entered is the editor's root, its crumbs starting
  over at it, with no crumb back to the file's root; anything else on the
  argument (a `trail`) is ignored. A product whose views lie below a root
  and that draws its own page enters them from the page by the diagram's
  own navigation request, which carries the trail. The name is not checked,
  as the open commands check it with `canOpenSource`: one the file does not
  have is entered, recorded and asked for at every save, and is the
  caller's to give rightly. Nothing is asked where the file has no editor
  of its own (none open, or the file shown in place inside another file's
  editor, which a refresh without `open` reaches). An entry, by this or by
  the open commands, forgets the diagram's own navigation of the moments
  before it in the file, which a model request from the diagram naming no
  view was given, over the view entered. A refresh with a name and no
  `open` is as #197 left it: it asks for the name, where no name is on
  record, every time, and records nothing. Said at `refreshDiagramModel`
  and `openDiagram` (shared `command-ids.ts`), at `DiagramOutline.activate`
  and in the extension README. `diagram-editor-provider-view-entered.test.ts`
  sets down what each way of entering a view gives at a tick, a save and a
  refresh naming another view; the command itself is `refreshCommand` in
  `open-diagram-target.ts`, tested there. A Dialogram older than this
  ignores `open` here: the view is drawn and not recorded.

- **`/untangle` in the chat.** In Build mode, on a diagram whose producer
  can write a definition's port order (`reorderEntityPorts`, wfpy), the
  agent lays the diagram out with Layout Diagram, the drawing to beat, then
  makes at most ten tries: Free Ports first, then an order it gives a
  definition, or Untangled. Each try is drawn on the diagram, fitted to the
  view, and saved nowhere; the agent reads its edge crossings and looks at
  its picture. The best is put to the person in a card with its picture,
  its crossings against Layout Diagram, and per source file each
  definition's port order old and new, with **Apply to N files** and
  **Discard**. Apply writes the orders, as one undo with the layout, and
  saves the try's drawing; the chat then shows the two drawings side by
  side. Discard draws the diagram as it was and writes nothing. The agent's
  tools are `untangle-start`, `untangle-try` and `untangle-propose`; the
  person's answer is carried out by the platform, not by the agent.
  - A chat command may answer with a prompt (`ChatCommandResult.prompt`):
    the agent carries it out as the turn, with no post-turn hook.
  - A diagram's session can put a card or a message with pictures to the
    person (`DiagramChatHost`; `DiagramChatConfirm.figures`); a picture
    clicked opens at full size over the panel.

- **The agents of a run started outside the IDE.** A run of a diagram's file
  started in a terminal, with the out dir the diagram watches, shows its
  agents in the Running agents bar as a run started from the IDE does: the
  run publishes its stream in `run.wf-stream.live.json` with its file
  (`sourcePath`), and the platform follows it for an open diagram of that
  file until the run ends (it says so, or a little after its file goes), the
  last editor of the file closes, or the IDE starts a run of its own. A run a
  kill left behind (its file there, its stream's port refused) is not
  followed until the file goes. A question the run's agents ask still goes
  to its terminal. Events a reconnect replays are forwarded once, and a
  run's stream is read only as that run's (a new run taking the out dir is
  not read as the old one), for the IDE's own runs too.

- **A CLI variable from a folder-list setting.** A profile's
  `cliEnvironment` names variables the product's CLI is started with, each
  from a setting under the profile's namespace that lists folders
  (`CliFolderListVariable`): a runtime's search path, for instance. Each
  folder is read as VS Code reads a path in its settings (`~`, `${userHome}`,
  `${workspaceFolder:name}`, `${env:NAME}`; `${workspaceFolder}` and a
  relative folder from the folder the CLI starts in, the run root), and they
  are joined by the platform's path list separator. An entry naming another
  user's home or a variable not known here is left out, and a run's output
  says so; so is one naming an unset variable or holding the separator. An
  entry that is a variable alone (`${env:PYTHONPATH}`) gives each folder of
  its value, so a search path the user has can be added to. A
  run (whose output says each variable given), `runCli` (whose result says
  which it gave), the plan and hierarchy exports (kept per variables: a plan
  made with others is not reused when the diagram next loads; an open
  diagram is not redrawn when the setting changes), the chat's graph and a
  status source all get them; the sidecar does not. A setting that lists
  nothing leaves the variable as VS Code was started with it; on Windows a
  variable replaces the one of any case.

- **CLI variables from a setting that names them.** A profile's
  `cliVariablesSettingKey` names a setting under its namespace whose object
  gives variables the product's CLI is started with, each with its value
  (`{"TOOL_HOME": "${workspaceFolder}/external/tool"}`): what a program
  needs that VS Code was not started with. A value is read with the
  variables of a folder-list entry (`~`, `${userHome}`, `${workspaceFolder}`,
  `${workspaceFolder:name}`, `${env:NAME}`) and is otherwise kept as written,
  since it need not be a path. A name that is not one (letters, digits and
  `_`, not starting with a digit), a value that is not text, or one naming
  another user's home or a variable not known here is left out, and a run's
  output says so. That output hides the value of a name that reads as a
  secret's (`*_KEY`, `*_TOKEN`, `*_PASSWORD`). In a workspace that is not
  trusted only the user's value is read. Every start of the CLI that gets
  the folder-list variables gets these, and the folder-list variables go
  over them; the sidecar gets neither.

- **Images in the chat, and a picture of the diagram for any agent.** An
  image pasted into the chat's composer (or dropped on it) waits above the
  text, small, with a button to take it off; the camera button beside Send
  attaches a picture of the diagram as it is drawn. They go to the agent
  with the message as ACP `image` blocks, and show under it in the
  transcript; a restored session says how many a message had (their bytes
  are not stored). PNG, JPEG, GIF and WebP, 5 MB and ten to a message
  (`@dialogram/shared` `chat-images.ts`); an agent that does not say it
  reads images (`promptCapabilities.image`) is sent none, and the panel says
  so. The diagram's MCP server answers `diagram-png` and `diagram-svg`, for
  the chat's agent and any other client of it: GLSP's own exporters drew a
  hidden copy through a `blob:` URL the webview refuses, so every call
  failed. The client now answers with the diagram as it is drawn
  (`diagram-picture.ts`, the export's SVG, or a surface's own image): what
  is in view, at 1:1, at most 2000 px on its longer side unless the caller
  gives a size or scale; the server asks for only that size, not one worked
  out from the model, and waits up to 15 s. A window that draws nothing
  gives an error, not an empty frame. The agent's hint names the tool.

- **What a node says, in its body.** A producer's `meta.summary` (a
  clause's rule, a step's purpose) is a paragraph under the node's ports, in
  the place of its family's mark (`node-summary.ts`): the UI font, a code
  span in the editor's without its backticks, drawn close in as a node's
  lines are. The server wraps it and sizes the node by it: the paragraph asks
  for `SUMMARY_WIDTH_PX` (240) unless it is shorter, its lines are balanced,
  and after `SUMMARY_MAX_LINES` (4) the last ends in an ellipsis. Widths are
  measured per character at the regular weight, as the header's name is at
  bold. Not drawn on a state, a frame, a symbol or a list row.
- **The root laid out in ranks.** A producer ranks the root's members
  (`meta.rank` on a node, `rank` on a group scope, a whole number from zero)
  and the root is laid out in that order along the flow, rank 0 first, one
  ELK partition each (`rootRankOptions` in `group-edges.ts`): a document's
  clauses in one frame per refinement layer, L0 to L3, where the layout
  alone put a frame wherever its edges pulled it. Unlike a group's rows,
  edges between the ranks are welcome. What starts the flow stands before
  the first rank (a unit's inputs, a source no edge enters, a crossed group
  pinned left) and anything else unranked after the last. Inside a frame
  nothing changes.
- **A connection the producer flags.** An edge's `meta.tone` becomes an
  `edge-tone-<tone>` class on its line, kept apart from its role (which edits
  read); `warning` and `error` are drawn in the editor's warning and error
  colours, over a product's colour for the role, and give way to the
  selection, the hover, a run's last token and the selection trace as a
  role's colour does. A wire several edges share keeps a tone only when every
  one of them has it.
- **A product, or a producer per node, keeps names on one line.** The header
  wrap is on by default; `storageOptions.headerWrap: false` (the sidecar
  toolkit's `headerWrap`) turns it off for a product whose names are code
  that must read as written, and a node's `meta.headerWrap` (a boolean) wins
  over the product either way, so a producer can keep its code nodes on one
  line and let its prose break.
- **A node says what it is to the picture.** A node's `meta.role` becomes a
  `node-role-<role>` class, the way an edge's role does: a hook the platform
  does not style and a product's stylesheet names. ndf-ide marks the clauses
  of other documents that a document's diagram draws only so its edges have
  somewhere to go, and draws them quieter; the kind (a neighbour is a
  requirement all the same) and whether a node opens (the project's own
  documents do) could not say that.
- **A list of one node family across the hierarchy, beside the hierarchy
  outline.** A product names a family (`nodeList: { family, title, codicon }`
  on its sidecar profile, `DiagramStorageOptions.nodeList`), and the canvas
  gets a second floating panel, its button directly under the hierarchy's:
  the family's nodes wherever they are in the hierarchy, under the
  instances holding them and no others. A single click finds a node in its
  view, as the hierarchy's node rows do. A double click opens what a double
  click on that node opens, without its view being opened: each row carries
  the node as the canvas would draw it, with the edges into it and what the
  last run left on them (shared `DetachedNode`), and the product's node
  openers are given it. A node that no opener can open yet is dimmed in the
  theme's disabled ink, says why as its tooltip, and takes no click; the
  others read in the editor's ink. Openers say so through a new, optional
  `NodeOpener.canOpen`, asked only by such lists. The rows are built on the
  server from the hierarchy's export (`GraphDocument.hierarchyGraphs`, given
  by the sidecar toolkit's model source with `cliHierarchyArgs`), found by
  the family rule the canvas colours by (now one function, shared
  `resolveNodeFamily`, used by the canvas and the server too), and given
  the run's tokens by the rule the canvas's edges are given theirs by (one
  function now, `edge-tokens.ts`, so at a trace step a row opens the step's
  token as the node does). Only the graphs that name the family's
  annotation are transformed, each once per export, and the run's
  arguments are published once with the list. A row may also be made unavailable by its producer
  (`HierarchyOutlineEntry.unavailable`). The outline panel is now one kind
  of panel (`OutlinePanelConfig`) of which the hierarchy and the node list
  are two.

- **A node opened in place may start open, keep its ports on its frame and
  be titled, and is then still that node.** For a node that is a container
  of a design, such as a block of code and the registers it holds, a producer
  says three things of the graph it gives the node (`meta.inner`).

  `open: true` draws the node open to begin with; the reader's closing it is
  what the layout file then keeps (`ToggleNodeOpenOperation.CLOSED`, beside
  `OPEN`). A layout saved while such a node was drawn closed, before its
  producer said so, is laid out again once, rather than opened with each
  frame over its neighbours.

  `pins: true` keeps the node's own ports on its frame as pins, named as
  they were on the node, inputs on the left and outputs on the right. An
  edge on one of them ends there, under its own id and with its ends named
  as before, instead of being carried on to the inner pins; the wires inside
  run from and to the pin, and across the frame where an input is wired
  straight to an output. A pin no edge ends on (a clock whose net the
  diagram leaves out) is on the frame all the same, under the members,
  placed by the frame and not by the layout, so every pin is where it was
  when a saved layout is opened again. A pin of role `clock` has a clock's
  wedge at the frame, under its name, as on a register's symbol: the one
  role the platform reads here. A pin is one port: a bundle of the node's
  ports is its members, each a pin, and a port's `side` is not read.

  `title` is what the frame is titled, drawn as written where a group's name
  is set in capitals, in a frame at least as wide as it.

  A node that says `open` or `pins` is a container, and its frame is that
  node: it carries everything the node carries closed (its name, type and
  producer id, its `meta` without the graph it now shows, its place in the
  source, its fields, facts and views, an error in its source, which marks
  the frame), so it is selected, shown in the panel, edited, gone to and
  found by name as the node is, and its pins are listed as the node's ports.
  What its producer offers on it (`meta.actions`) is offered on the frame
  and on its pins, not on what the frame holds. A run state is not drawn on
  a frame, as before. A node that says neither opens as it did: its frame
  is a group's, and none of this applies to it.

- **A product's host code runs its CLI as a run does.** The profile
  `createSidecarDiagramProfile` returns has `runCli(file, args, { timeoutMs })`
  where the CLI runs a diagram (not with `cliRuns: false`). It starts the CLI
  exactly as a run of `file` starts it: the command setting scoped to the
  file, its default when blank, `-m <module>` for an interpreter, from the
  run root. At the deadline it is stopped: on POSIX it leads its own process
  group and the whole group is stopped, on Windows only the CLI itself. The
  deadline is `timeoutMs` when positive, else the graph-load deadline for
  the file. It never throws, and answers `CliRunResult`: `exitCode`,
  `stdout` and `stderr`, and a `failure` (`no-command`, `start`, `timeout`,
  or `internal` when the toolkit could not work out how to start it, a
  setting it could not read for instance) with a `message` when the CLI did
  not run to its end, and the `cwd` it was started in; an exit other than 0
  is the CLI's answer, not a failure. A product asks the CLI
  what a run would find instead of copying the rules for where and how a run
  starts, which stay the toolkit's own (`cli-invocation.ts` and
  `run-root.ts`, which the run driver now calls too). The profile's other
  CLI starts (the `cli-plan` graph export, a status source) start in the
  same folder (see Changed).
  - A run whose CLI setting and default are both blank says only that
    (`Cannot run: ... names no command`); it no longer names a workspace
    folder, `package.json` or `.git`, which cannot cause it, and no longer
    looks for the run root first.
- **A product is told when a file's diagram opens and when it has closed**
  (`DiagramProfile.onEditorOpened(uri)`, `onEditorClosed(uri)`): once when
  the file's first diagram editor opens, and once when its last closes, not
  when one of two closes. A product that keeps something per diagram (a
  layout service, a worker, a cache) lets go of it there; one watched the
  tabs itself to find out. Not called at window close. What the hook throws
  or rejects with is logged, and the editor opens and closes all the same.
- **A load nobody waits for any more is told so** (`ModelSourceOptions.signal`,
  an `AbortSignal` beside `progress`). It is aborted when the diagram's
  editor closes, and when a newer request for the same diagram arrives
  while `getGraph` runs (a save, another view, a refresh), once the diagram
  shows a graph: GLSP runs a session's requests one at a time, so the newer
  one would otherwise wait for the old to finish, and then draw over it.
  The reason says which (an `AbortError`). A product stops its compiler,
  worker or request; the platform draws nothing of a load whose signal was
  aborted, whatever `getGraph` returns, and does not end the loading
  indicator for it, which the newer load now speaks for.
  - The signal covers `getGraph` and nothing after it. Once `getGraph` has
    answered, nothing aborts it, and the platform draws the answer even when
    a newer request arrives during the layout; the newer one then draws
    over it.
  - A request replaced while it still waits behind another never calls
    `getGraph`: a save, then a refresh, during a slow load runs the load for
    the refresh only.
  - A diagram's first load is not replaced. Until a diagram shows a graph,
    the reader waits for a picture, any picture: the first load is drawn,
    and the newer request after it, as before. Only the editor closing
    aborts it.
  - A request nobody is waiting on (a run's overlay redrawn) neither aborts
    a load nor is aborted by one, only by the editor closing.
  - The session's dispatcher sees the newer request arrive
    (`LoadCancellingActionDispatcher`, bound by `WorkflowDiagramModule`; a
    product's own diagram module gets it by extending that one).
- **A product can say what its diagram is doing after the platform has
  drawn it** (`DiagramProfileHandle.loading.report(uri, progress)`,
  `loading.end(uri)`): a layout it streams in, a second pass. The same
  indicator the platform's load uses, on every editor of the file, centred
  while the diagram is empty and as a pill once it has a picture. A product
  reached it through an internal import of the client's
  `loading-indicator`. `loading` is optional on the handle: a Dialogram
  older than this reports the same API version and has none, so a product
  calls `handle.loading?.report(...)`.
- **A product can put its own words in place of the platform's loading
  steps, or none** (`DiagramProfile.loadPhaseWords(phase, words, facts)`,
  with `phase` one of `reading`, `drawing`, `laying-out`, `routing`).
  "Drawing the diagram, 1 node, 0 edges" is wrong for a product whose graph
  is a frame round content it streams afterwards. Handed the step, the
  platform's words and the file and counts they were made from, it returns
  other words, `false` for nothing at that step, or nothing for the
  platform's own. Threaded to the server as
  `createWorkflowGlspVscodeServer({ loadPhaseWords })`.
- **A product's "Go to source" can keep the diagram in sight**
  (`ctx.revealRange(uri, range, { beside, preserveFocus })` in
  `onWebviewMessage`). Where the file is not open in another group,
  `revealRange` shows it in the active group, the diagram's, over the
  diagram, so a product that wanted it beside opened it itself. With
  `beside`, a file open in another group is shown there and any other in
  the group beside, even where the diagram's group holds it in a tab behind;
  `preserveFocus` leaves the focus on the diagram. Without options it shows
  the file where it always did.
- **A product can say which diagrams a changed file reloads**
  (`DiagramProfile.watch.affects(changed, open)`). A change on disk to one of
  a product's sources reloads every open diagram, and a change to any other
  file its `watch.globs` name reloaded none: the watcher dropped every file
  that was not a source, so a side file a product reads (a manifest, a
  technology file) never reached its diagrams. With `affects`, every file the
  globs see is asked about, and so is each save of a source in the editor;
  the diagrams it names are reloaded, with the changed file's own. Changes
  within the quarter-second debounce are taken together. Without it, nothing
  changes. `watch.globs` may now be left out, for the globs the source
  extensions give (every file, with none declared), so that `watch` can
  carry `affects` alone; an empty list watches nothing on disk, and only a
  save in the editor reloads.
- **View options in the palette.** What a reader may show and hide is the
  producer's to declare and the platform's to draw: checkable groups under
  the palette's tools, in the palette's own markup and theme (shared
  `view-options.ts`, diagram-client `view-options-palette.ts`). A group is
  a heading that opens and closes (remembered per product), with how many
  of its lines are checked, All and None; a line has a box, an optional
  colour swatch and, on hover, Only (Alt+click does the same); Space and
  Enter work on a focused line. A line that cannot change now says why in
  its tooltip and reads as such (a dashed box, a "no" mark), not as one
  unchecked. A `one` group is radio buttons. A long group scrolls under its
  heading. The palette's filter filters the lines too.
  - Declared as data, by the profile for every diagram
    (`DiagramProfile.viewOptions.groups`) or by the model source with each
    graph (`GraphDocument.viewOptions`), which is how lines that exist only
    when the content has them come and go. They ride on the root model as
    `wf:viewOptions`, with the file's choices already applied, so the first
    drawing of a reopened file is already right.
  - The host holds the truth, per file, beside the file's layout
    (`.layout/<file>.layout.json`, `viewOptions`; every write of the layout
    keeps it): it survives a reload and a reopen, and it can be read and set
    with no diagram open. `DiagramProfileHandle.getViewOptions(uri)` and
    `setViewOptions(uri, changes)` are what a chat tool that shows or hides
    things calls; every open diagram of the file follows. Both are optional
    on the handle: a Dialogram older than them reports the same API
    version, so a product checks before calling. A file's declaration is
    every group its graphs have declared, the newest of each, with the lines
    an older declaration of it listed that the newest lacks (after the
    newest's own; the newest's label, kind, `disabled` and defaults win, and
    in a `one` group its line is the one checked by default; a group
    reloads, or is not kept, if any declaration of it says so), so two
    editors showing views that declare different groups, or one group with
    other lines, each keep theirs, save a pick equal to the newest's default
    for a line not chosen yet, which is not kept: All, None and Only turn
    every line.
  - A click is in force in the webview at once: the platform dispatches
    `ViewOptionsChangedAction` (`dialogram.viewOptionsChanged`), which a
    product's client module handles to redraw with no round trip, and asks
    `ViewOptionsService` what is checked. The host is told after, keeps it,
    tells every diagram of the file the lines that turned, and tells the
    product (`viewOptions.onDidChange`). The diagram the click came from
    hears the host's result too: a change the host made just before (a
    chat tool's) can leave another state than the click showed, and the
    diagram follows the host's. The webview hears the host from the start:
    a line the host turns while the first model is laid out is applied over
    it. A change is taken only for a file its editor shows. A group marked `reload` has the
    model asked for again, and `getGraph` is handed the choices
    (`options.viewOptions`) for a producer that leaves things out itself;
    `persist: false` keeps a choice for the session only. A load abandoned
    on the way (`options.signal` aborted) declares nothing for the file.
  - A palette with no tools no longer says "No results found." with view
    options, or with nothing at all (its empty body is not drawn); it says
    so when a filter matched neither a tool nor a line.
  - Ids are kept exactly as the producer gave them, which is what it looks
    its choices up by. In a `one` group the line declared `checked: true`
    is the one checked; a disabled line there is still let go of when the
    reader picks another, so one line stays checked.
  - A product that declares none sees no change: no root argument, no
    palette section, the same documents from its model source.
- **A diagram surface: a product draws the diagram's content itself.** A
  picture of millions of shapes is no graph of nodes; a product that draws
  one on a canvas or in WebGL kept the platform's viewport, Fit, palette,
  outline, property panel and chat only by reaching into Sprotty's DOM and
  GLSP's classes. It now binds a `DiagramSurface` in its webview module
  (`diagram-surface.ts`, exported from `@dialogram/diagram-client`), plain
  data and plain DOM with no Sprotty or GLSP type in it, and the platform
  does the rest (`diagram-surface-host.ts`):
  - The element the surface makes is put under the diagram's SVG, sized to
    the canvas, the SVG's background made transparent above it. The surface
    is told the viewport (`scrollX`, `scrollY`, `zoom`, the canvas's size and
    the device pixel ratio) at the first render and at every change after,
    each frame of an animated Fit included, and nothing when nothing moved;
    told a new size, a new theme (VS Code's four kinds) and new
    `graph.meta.surface` data from the producer; and disposed with the page.
  - Fit and Center frame its `bounds()` with the graph's, and its selection's
    bounds as they frame a selected node.
  - A click where no diagram element is, and not a pan, reaches its `click`
    in the model's coordinates. What it selects (`context.setSelection`: a
    title, a kind, a note, where it is written, sections of rows whose values
    may hold links) is drawn by the property panel with its own section
    builder, opened by the same rule as a node's (when pinned), kept through
    the platform's own model updates, and put in the chat's selection
    context. It is cleared as any selection is: by Escape, by a node selected
    (and a node's selection by it), and, for a surface that hears no clicks,
    by a click on nothing, which leaves the panel showing it, as a click that
    deselects a node does. A link in a row goes back to the surface
    (`followLink`); it carries no `href`, so the panel never reads it as a
    graph node's. A double-click there is the surface's too (`clickCount`
    2): over a surface that hears clicks, the graph's whitespace no longer
    shows the root's properties on a double-click, which replaced what the
    surface had just selected.
  - The palette's export button, and the product's export command
    (`commands.exportSvg`, which asks the webview for the same export), save
    the surface's `exportImage()` as a PNG through the export path the SVG
    uses (its dialog, beside the file); without one the export is the SVG,
    as before.
  - Its context offers `setViewport`, `reveal`, `fit`, and `freeArea()`: the
    largest part of the canvas the platform's overlays leave free, so a
    product places what it reveals there instead of keeping its own copy of
    the overlay list. `reveal` centres a rectangle at the zoom there is, as
    Center does (all of it on the canvas when it fits there, the whole
    canvas covered when it is larger), or with `fit` fits it as Fit does
    (into the whole canvas when no free area has room for the margin),
    within the zoom limits. `reveal` and `fit` are animated
    unless `animate: false`; `setViewport`, what a surface's own pan or zoom
    calls, is not unless `animate: true`.
  - The palette's header and the breadcrumb get a background over a surface,
    which they did not need over the plain canvas.
  - An empty graph with a surface is a diagram like any other: the producer
    sends `nodes: []` and `meta.surface`, and the server passes the data on
    the root's `wf:surface` (`WorkflowDiagramMetadata.SURFACE`). No scaffold
    node is needed.
- **A supported channel for a product's own webview messages.**
  `postToHost(message)` and `onHostMessage(listener)` (also a surface's
  `context.host`) replace reaching for the platform's `window.__calVscodeApi`.
  The host side is the existing `DiagramProfile.onWebviewMessage` and
  `postToWebview`. Types starting with `dialogram.` or `chat.` are the
  platform's: posting one is refused, and listeners never hear them, nor
  GLSP's own traffic.
- **The zoom range is a profile's or a surface's to set.**
  `clientBehavior.zoomLimits` (`{ min, max }`), and a surface's `zoomLimits`
  over it, replace GLSP's 0.1 to 20 for the wheel, Fit, Center and a set
  viewport. GLSP sets its range after every product module, so a product's
  rebinding of the viewer options lost; the platform now sets the one it is
  given on the built container. A floor below 0.1 widens the scroll range
  with it, or it could not be reached. A range that is not one is ignored
  with a warning. With several surfaces bound, the range is that of the
  surface used (the last one, a later binding of an `id` in an earlier
  one's place).
- **A Fit or Center the zoom range stops keeps the content in the middle,
  on the canvas.** Sprotty clamps the zoom after working out the scroll for
  the zoom wanted, and keeps that scroll: at a maximum of 5, a Fit of a
  single 100 × 50 node on an 800 × 600 canvas put its middle at (260, 195),
  and at a floor of 0.25 a Fit of a 20 000 × 10 000 diagram put it below the
  canvas, which showed nothing. The scroll is now worked out again for the
  zoom the range allows, around the content's middle, for Fit, Center, the
  first view and a surface's `reveal`, and the content is then kept on the
  canvas as Center keeps it: fitted at a floor of 0.5, a 2200 × 1000 diagram
  on a 1200 × 800 canvas stops a margin inside the left edge, where keeping
  its middle left of the palette would have cut off 92 pixels. A Fit the
  range leaves alone is not moved. It reached every product at GLSP's own
  0.1 to 20 too, for a very small diagram or a very large one.
- **A first view that fits.** `clientBehavior.initialView: 'fit'` shows a
  view never shown in the editor fitted rather than centred at zoom 1.
- **A surface's selection in the chat's hooks.** `selectionContext.render`
  and `turnContextProvider` are called with a third argument, a
  `SurfaceSelectionSummary` (ids, title, kind, rows as text, capped), when the
  surface has a selection, and only then; a slash command's context carries
  it as `surfaceSelection`. Without a `render`, the turn context says what is
  selected and its rows.

- **A diagram that is loading says so, and says what it is doing.** A large
  design takes seconds to read and seconds more to lay out, and for all of
  that the canvas was empty. It now shows a turning circle with, under it,
  what is being done, how big the job is, and from two seconds on for how
  long (`loading-indicator.ts`; the MLIR viewer had it first). In the middle
  until the first model is drawn; from then on as a pill near the top (a view
  opened from the outline, a refresh, a file that could not be drawn being
  read again), and then only when the wait passes 300 ms. It reports and
  never blocks.
  - The platform says its own steps: opening, reading the file, drawing
    ("177 nodes, 565 edges"), laying out, routing.
  - What is inside "reading the file" is the product's to say:
    `getGraph` is handed `options.progress`, to call with a `LoadProgress`
    (`message`, and an optional `detail`) before anything that can take a
    second: a compiler, a build, a server being started. Absent on a load
    nobody is waiting on, so it is called as `options.progress?.(...)`, and
    not listened to once `getGraph` has answered.
  - The words go from the server to the host (`loadProgress` on
    `createWorkflowGlspVscodeServer`) and from there to the webview as a
    message of their own (`dialogram.loading`), so that they arrive while the
    model is being asked for and not behind it.
  - The end of the wait is said the same way, by the session's
    `LoadProgressReporter`: `done` with `model` when the model the reader is
    waiting for is about to be sent, and the indicator goes at that model;
    `done` alone when the load failed or had nothing to draw, and it goes at
    once. A model by itself does not end a wait the host has spoken of: a
    refresh made behind the reader's back lands in the middle of a first
    open, whose layout is still running. Such a request says nothing, and
    submits its model quietly (`submitQuietly`).
  - Every product on the stock client has it: the stock starter raises it,
    and so does `workflowFeaturesModule`, for a product whose starter is its
    own. A client that takes neither (the MLIR viewer) is as it was.
  - Not for the loads nobody asked for: the polls that redraw a run's
    overlay, and the host's own refreshes behind the reader's back.
  - Where the host shows this, GLSP's "Model loading in progress" notice is
    not started: it was a second, vaguer word for the same wait.
  - A screen reader is told each step through a status region that is in
    the page before it is given its words, and not the seconds.
- **The outline on demand.** A group row of the outline may be `lazy`: it
  says how many rows it has (`count`), and its rows stay in the host, asked
  of the profile's `outline.page(file, { group, offset, limit, query })` a
  page at a time as the reader opens the group and scrolls it (shared
  `outline-pages.ts`, extension-core `outline-host.ts`). A filter typed in
  the panel is answered there for those rows; the rows the outline carries
  are still filtered in the webview. A lazy group stays closed until the
  reader opens it.
  - Only the rows in view are in the DOM, for every outline: rows are one
    height (22 px), so which are in view is arithmetic
    (`outline-rows.ts`), and a list of 200 000 rows scrolls as one of forty.
    A scroll asks for the pages it stops on, not every page on the way
    (`outline-pager.ts`); past what a browser scrolls, a pixel of scrolling
    stands for more rows. Each lazy group's first page carries its count,
    and is asked for once under the filter typed, however many lazy groups
    the outline has; a count still to be asked under a filter the reader
    has typed past is not asked. Coming back to a filter asks for the counts
    of it the panel has not kept.
  - A page may hold fewer rows than asked (a producer that reads in smaller
    batches): the panel asks for the rest from the first row missing. Only
    `total` ends the list; an answer with no rows short of it shows the rest
    of the page as not loaded, with why, and is not asked again. A row
    given without an `id` keeps its place and does nothing when clicked.
  - A row that is no node of the graph (a lazy row without `nodeId`, or an
    outline row with the new role `item` and its own `id`) is the
    product's: a click or a double click calls `outline.activate(file,
    { id, group?, open })`. A lazy row with `nodeId` is found in the view
    as a `node` row is.
  - The product points the outline at a row with
    `DiagramProfileHandle.revealOutlineRow(uri, { id, group?, index?, show? })`:
    the rows down to it open, the page it is on is fetched (its place asked
    of `outline.locate` when the product did not give it), it is selected
    and scrolled into view, and a filter that hides it is cleared when the
    row is there without it. Without `outline.locate`, a row whose place is
    not given is revealed only from the pages already read. `revealOutlineRow`
    is optional on the handle, as `loading` is.
- **A graph that grows keeps its picture still.** A producer may say its
  graph grows a step at a time (`graph.meta.incremental`): a schematic of a
  netlist that starts from one cell and takes in a pin's fan-in when asked.
  For such a graph a saved layout is used as long as it places some node,
  where any other graph is laid out afresh for want of one place. The nodes
  it does not place are put beside the nodes they are wired to once the
  client has measured them (`incremental-placement.ts`): a node that drives
  a placed one in the column to its left, a node a placed one drives in the
  column to its right, at the height that makes the wire straight, and where
  that place is taken at the nearest free one, along the column or a column
  further out, as many columns out as it takes: a pin that gains a thousand
  loads fills column after column, and no node is put on another. A node
  placed this way is a neighbour for the next, so a
  chain unrolls a column at a time; a pin's fan-out reads top to bottom as
  the pins do. A piece wired to nothing placed (a cell picked from a list,
  with the stubs of its pins) is started under the diagram from the node of
  it with the most wires, set in and down by the room its neighbours take,
  and grows from there as the rest does; a node wired to nothing at all is
  parked under the diagram. A new member of a group goes under the group's
  members, in the group, and the frame grows to hold it. Nothing already
  placed moves. The nodes that have a place are the ones the load gave one,
  from the view's own layout or, for a view shown on its fallback's, from
  that: such a view gets a layout of its own when it grows, with every node
  and wire where it was drawn and the new ones added. The place of a node
  that is gone is dropped with it, so a node parked later is not put on it.
  Only the wires this touches are routed: the new nodes' own, those whose
  saved route a new node now sits on, and those at the frame of a group that
  grew. A
  graph that grows with no node placed yet is laid out whole, as any graph
  is on its first open; Layout Diagram still tidies the whole picture.
- **What a producer offers on a node, carried to the product's command.** A
  node's `meta.actions`, and the graph's for the canvas, list what a reader
  can do that the platform has no word for, each an `id` of the producer's
  own and the `label` a menu shows. The context menu lists them first, in
  the producer's order, on the node and on any port or label of it, and on
  the canvas before the unit's views; an
  action marked `doubleClick: "node"` is what a double-click on the node
  does, one marked `"port"` what a double-click on one of its ports does
  (`menu: false` keeps it off the menu), in place of anything the platform
  would open. The product names the one VS Code command that carries them
  out (`clientBehavior.nodeActionCommand`), called with a
  `NodeActionRequest`: the action's id, the file and unit shown, the
  producer's id of the node, its label and meta, and the port clicked. The
  document says what is on offer and the product what runs: a graph cannot
  name a command. Without the command nothing is offered: the client leaves
  the entries out of the menu, and a double-click does what it did.
- **A refresh can name the node to go to.** The refresh command
  (`commands.refreshDiagramModel`) takes `reveal`, the label of a node: the
  diagram selects it, in place of what was selected, and centres it, keeping
  its zoom, when the model that has it arrives (`RevealNodeAction`,
  `dialogram.revealNode`). What a product's
  command added is not always where the view is: a cell picked from a list
  lands under the diagram. A name no node answers to within twenty seconds
  is forgotten, so a later load does not move the view for it.
- **NAND, NOR and buffer symbols.** `meta.symbol` takes `nand`, `nor` and
  `buf` beside the gates it had: an AND and an OR with a bubble on the
  output, and a NOT's triangle without one (`SymbolGeometry.hasBubble`,
  `hasCurvedBack`).

- **A read-only view may let its transitions be drawn and deleted.** A
  producer that says so (`graph.meta.edits: ["transition"]`, with what may
  take one in `graph.meta.transitionLabels` and each state's name in what
  the automaton is written in in its `meta.state`) gets a Transitions group
  in the palette. A transition drawn from a state to a state asks which of
  the labels takes it (an agent names one in the operation's `label`) and
  the producer writes it (`addTransition`: `from`, `to`, `label`); a
  transition deleted is taken out by its id (`removeTransition`). Both name
  the view as it was asked for (`network` and `view`, or `rootNetwork` and
  `instancePath`) and the diagram's file (`document`), the one the undo
  reverts. A refusal is shown, and nothing is drawn or deleted that the
  producer has not written; a transition refused among several deleted
  stays, and the others go. The rest of the view stays read-only: a state
  is not deleted.
- **A palette per view, with what the producer says it can make.** The
  palette of a read-only view is asked of the server for that view, again
  when the view changes, and holds what the view lets be placed or drawn:
  an Automaton group with State where the view takes states
  (`graph.meta.edits` has `state`) and Transition where it takes
  transitions, then what the producer declares it can make
  (`graph.meta.creates`: `id`, `label`, `description`, `icon`, `group`, and
  `asks`, each a `key`, a `prompt` and a default `value`), in the order
  declared, in their groups. Placing one asks its questions (an agent gives
  the answers in the operation's arguments) and the producer writes it
  (`viewCreate`: `create` and the answers), undone as a transition is. An
  ask keyed `create` is dropped, and no answer replaces the arguments that
  name the view (`network`, `view`, `document`, …). The palette is asked
  again only after a model whose view, edits or creates differ from the
  last one's (after every model where an item is dynamic, as before). A
  node the producer marks `meta.delete` (a state, a port, a row of a list
  it draws) can be deleted, and the producer takes it out (`viewDelete`:
  the node's id, `element`); a refusal is shown and that node stays.
- **A state placed before anything is written of it.** An automaton
  written as its transitions has no state that no transition names: a
  state placed with the palette's State (asked its name; an agent gives
  `name`) is held by the editor with the view's layout (`unwrittenStates`)
  and drawn dashed, its name in italics, until a transition is drawn from
  or to it. That transition names it to the producer (`addTransition`'s
  `newStates`), which writes both. Undo and redo of a placed state, and
  deleting one, change only what the editor holds. A written state the
  editor once held is let go of when the producer takes it out, and kept
  when it refuses. A delete of both kinds is one edit, on a compound
  command that changed nothing when none of its parts did and is undone
  when each part that changed something can be
  (`CompoundCommandThatMayChangeNothing`, beside `WorkflowCommandStack`);
  so is a state named but not given (a dismissed prompt), which leaves no
  entry on the undo stack.
- **An automaton.** A node of kind `state` is a state (`node:state`), a pill
  as wide as its name, the initial one marked; an edge from a state to a
  state is a transition (`edge:transition`), labelled with its label, its
  place in the order its state tries it in (`meta.order`), a mark where it
  has a guard (`meta.condition`); the tokens it takes and gives
  (`meta.tokens`, `In×384 → Out`) are in its tooltip, not on it, since
  selecting it draws its links to the ports. Most automata are laid out in
  layers from the top down, the initial state first, so they read the way
  they run; a hub (one state in two thirds of the pairs of states with a
  transition between them, next to four others at least) is placed by
  stress, round that state, up to 16 states. A transition has no route: the
  client draws it from its states' places (a curve bowed when both ways
  exist and bent round the states in its way, a loop into the widest gap,
  the labels of the whole automaton placed together), and the server lays
  out with the same arithmetic, now in `@dialogram/shared`, so what goes
  round the automaton keeps clear of its loops and labels. A large
  automaton is made small: a run of three states or more with one way in
  and one way out is one state listing its steps, the first five and how
  many more when it is long, all of them in its tooltip (`+` unfolds it, `−`
  on its first state folds it again), and the ways into a state entered from
  five or more are short arrows ending in its name. Round it, the unit's ports
  in columns close beside what is drawn, and the groups pinned to it. A link
  drawn on selection may end at a transition, anchored at its label.
- **A group can be pinned on the left, and be a list.** `pin: 'left'` puts
  a pinned group in a column on the left of the diagram, the first on top.
  `list: true` on a group's scope draws its members as the rows of a table
  instead of cards: a row each, its name then its `meta.lines` in columns
  the list's rows share, in the editor's fixed-width font, its family's
  colour down its left edge; a line's `kind` is the class
  `list-row-cell-<kind>` for a product to colour. A row is an element as a
  card is (selected, opened at its source, the end of a link, which leaves
  it by a side). Beside an automaton, a list much taller than it goes on in
  a second column.
- **An edge can end at a group.** An edge whose end names a group's scope
  (`to: 'scope:run'`) ends on the group's frame instead of at a member: a
  transition into a state, where the state is a group of what can happen in
  it. Every edge that ends at a group arrives at one place on its frame, on
  the left, and keeps its arrowhead; an edge that starts at a group leaves
  from one place on the right. An edge between a group and something inside
  it is not drawn as a line: the group gets one loop on its frame for all of
  them, which keeps their captions and errors as its tooltip and is drawn in
  the error colour when one of them is in error. A group whose label is empty
  has no title and no header band, a group that holds nothing keeps room for
  its title (140 × 66 at least), and a scope's `label` now reaches the
  document from a sidecar's export (it was dropped, so a sidecar's groups
  were titled by their ids). The selection trace counts a group an edge ends
  at as on the path and leaves what it holds unfaded.
- **A group can be pinned to the top.** A producer pins a group with
  `pin: 'top'` on its scope: what belongs to the whole picture rather than to
  a place in its flow (a legend, the variables a state machine works on).
  Pinned groups are laid out apart and stacked in a band above the diagram,
  the first on top, their left edges on the diagram's; the rest is laid out
  as if they were not there, and the band clears its highest route as well as
  its highest node. A pinned group that an edge crosses or ends at stays in
  the flow, since its edges need it there; a group nested in another is not
  pinned.
- **Links drawn only on selection.** An edge a producer marks
  `meta.onSelection` is no edge of the diagram: it takes no part in the
  layout, crosses no frame, and is not drawn until one of its ends is
  selected. Then every such link of the selected node appears over the
  diagram, the node at its other end outlined, and the rest of the diagram
  all but disappears (see "The rest of the diagram all but disappears
  behind a selection's links" under Changed). For relations too many to
  draw at once: the state an action reads, the actions that take a token
  from a port. Its ends name nodes (a port names its node, a group scope
  its group); `meta.role` gives it the class
  `selection-link-<role>` for a product to colour, `meta.label` a word on
  it, `meta.bidirectional` an arrowhead at both ends. A link leaves a node
  by the side facing the other end, or by the side across when a neighbour
  of the node's own frame is in the way; links sharing a side are spread
  along it in the order of the directions they lead in, so they fan out
  without crossing, and two links between the same two nodes run side by
  side. Where the platform draws a node as something else the link ends
  there: at the frame of a node opened in place, at the bus a port of the
  unit is folded into; no bus counts a link among its wires, and a link
  between a frame and what is in it is none. With the selection's trace on,
  what the links lead to is not faded, and an edge on the trace, selected
  or in error is not dimmed. The word on a link sits at the middle of its
  curve, or a little along it where another link's word is already there.
  A node's `meta.sameAs` names what it is one
  drawing of: selecting it outlines the other nodes that draw the same.
- **A group can be marked as the one the flow starts in.** A producer marks
  a group with `initial: true` on its scope: the initial state of a state
  machine, the first stage of a pipeline. Its frame gets a filled dot and a
  short arrow before its title, as a statechart marks its initial state; a
  group with no title has the mark alone, in the room it keeps for a header.
  The mark says what the group is: the layout does not move it. A product
  colours it with `.workflow-node-group .group-initial-mark { color: … }`.
  It takes 24 px of the title's room, and a frame is not made wider for its
  title: a long title in a narrow frame runs past it sooner.
- **A view can be of the instance, not of the definition.** A producer marks
  a view it offers on a node with `of: 'instance'` (`meta.views`:
  `[{ id, label, of? }]`). By name, a file answers for the definition it
  holds under that name; for a unit made per instance (by a factory, with
  the instance's parameters) that is another one. A view so marked is asked
  of the editor's root, by the path of instances that leads to the node
  (`rootNetwork` and `instancePath`, with `view`), as a drill-down into a
  nested unit already falls back to; its file is asked by name only when the
  root has no answer, and the reader is then told that what is shown is the
  definition's (a warning, with the root's reason). The mark stays on the
  view's crumb, so the trail leads back to the same view; it is acted on
  only for a trail that reaches the node through an instance at every step.
  It is said of a view a node offers, and acted on by the model source that
  asks a sidecar for its graph: a product whose graph comes from a CLI's
  plan asks by name, as before, as does any view without the mark.
- **Lines of text in a node, read close in.** A producer puts lines of text
  in a node with `meta.lines` (`[{ text, kind? }]`, or plain strings; six at
  most, each cut at 48 characters): what a reader zooms in for and the
  property panel is too far away for, such as the condition a step waits on
  or what it takes and gives. Each line is a band across the bottom of the
  node's body, which is taller by them and as wide as the longest. The band
  is always drawn and carries `node-line-<kind>` for a product to colour, so
  which nodes have a line of a kind is seen at any zoom; its text is detail
  (`zoom-detail`), drawn only close in. The cut is by character and counts a
  wide one (East Asian, an emoji) as two columns of the fixed-width font the
  lines are set in; control characters and marks that turn the direction of
  the text are taken out. A symbol takes none, nor does an `if`, a loop or a
  port of the unit. The members of a row of a group now stand on one line
  along their tops, where a node with lines beside one without would have
  been centred on it. A diagram laid out before its nodes had lines keeps
  its saved places: a node grows downward where it stands, until the next
  layout.
  as if they were not there, and the band clears its highest route as well as
  its highest node. A pinned group that an edge crosses or ends at stays in
  the flow, since its edges need it there; a group nested in another is not
  pinned.
- **A group can be laid out in rows.** A producer puts the members of a
  group in rows with `meta.row` on a node, or `row` on a group nested in it
  (a whole number from zero, the first row on top): the actions of a state
  by the order they are tried in, say. The members of a row sit side by side
  in the order the producer gave them, the rows one under another; a member
  with no row comes after the last, and a member opened in place keeps its
  row. Rows are for members that relate only to what is outside their group:
  a group with an edge between two of its own members is laid out by its
  edges, as before. The pass that pins sources and sinks to the outer layers
  on opening leaves a row's members alone, and no longer pins a node that
  has no port at all (it is neither).
- **A definition the producer named is opened as it is.** A node whose
  producer resolved its type itself (`meta.referencedSource`: a sidecar that
  imported the module, a compiler that elaborated the design) carries
  `cal:referencedIsDefinition`, and "go to definition" on it (the
  double-click, **Go to Source**) opens that file and line without asking
  the host's navigation provider. With `navigation: 'python'` the provider
  asked Pylance first and took its answer over the producer's: a language
  server configured for another interpreter, or with other import roots,
  could open another declaration of the same name, with no sign that it had.
  The provider is still asked for a node whose producer gave only where it
  is written, and when the named file is gone.
- **The Python language server's import paths, from the sidecar.** A profile
  that names `pythonAnalysisPathsSettingKey` has its sidecar asked, when a
  diagram is opened, where its interpreter imports the file from (the
  `pythonEnvironment` op: the file's import roots, and the folders its
  installed packages come from). What the editor lacks is added to
  `python.analysis.extraPaths` of the file's workspace folder: the roots
  always, the installed packages only when the Python extension is known to
  have another interpreter selected. Paths are added, never removed; a folder
  whose `pyrightconfig.json` sets `extraPaths` is not written to (its author
  is told what it lacks), nor one whose `pyproject.toml` sets them; a sidecar
  that does not advertise the op is not asked. The named setting (default
  `true`, declared by the product) turns it off, as does **Stop Adding
  Paths** on the notice. The folder's effective list is what is extended, so
  entries set at user or workspace level are copied into the folder's.
- **An open reveals the editor a file already has.** A double-click on a
  node (its source, a viewer's file, a reference) opened in the diagram's
  group even when the file was open in the group beside it, as a second
  editor. An open now looks at the open tabs first
  (`extension-core/src/extension/diagram/open-in-place.ts`) and shows the
  file where it is, in the kind of editor asked for: the diagram of a file
  is not its text, and a diff is no file's editor.

- **The launcher.** Some outputs have no editor in VS Code: a chip layout
  opens in KLayout, not in a tab. A profile's new `launch` command
  (`DiagramCommandIds.launch`, named by the product: `workflow.glsp.launch`
  in wfpy-ide) starts an external program in its own window on the arguments a
  viewer gives it: the program first, then its options as they are, and
  path patterns (`{path}/results/*/*/*/6_final.gds`) replaced by the files
  they match, so a viewer's fixed arguments can name the files inside a
  folder token. A pattern that matches nothing, or a path that does not
  exist, stops the launch with a message saying which. The program starts in
  `<settingsNamespace>.launcher.workingDirectory` when set, else in its first
  file's folder; each launch's command line and output go to the profile's
  Launcher output channel. It runs only in a trusted workspace, and the
  user is shown the command line and asked before a program starts
  ("always" covers that binary, found on the PATH once, with those options,
  in that workspace folder). The
  program outlives the window that started it. A product has the launcher
  by naming the command; none is derived
  (`extension-core/src/extension/diagram/launcher.ts`).

- **A wire's bits as the producer's language writes them.** A producer can
  give the bits of a port a wire is in its own syntax beside the bits
  themselves (`fromSliceLabel`/`toSliceLabel` with `fromSlice`/`toSlice`:
  VHDL's `(7 downto 4)`, `(0 to 3)`), drawn as they are instead of `[7:4]`
  (`EDGE_FROM_INDEX_LABEL`, `EDGE_TO_INDEX_LABEL`, `indexLabelText`). Wires
  meeting one port are still ordered by their bits, and spaced by the text
  drawn. hdl-sidecar gives it for VHDL units.

- **The text comes in with the zoom.** Zoomed out below 50%, the nodes
  draw no text: their boxes, ports and wires, and a group frame its title.
  From 50% each node's name is drawn (its header, a boundary's name, a
  symbol's caption and operator), and the pills a run puts on edges (a
  queue's depth, the open button); from 80%, everything: the ports' names,
  the type under a node and a structure's condition line, its badges, what
  a wire carries and its bits. The diagram's svg carries `detail-far`,
  `detail-mid` or `detail-near` (`DetailGraphView`, `zoom-detail.ts`) and
  the stylesheet hides the rest with `display: none`, so the browser
  neither lays out nor paints it on an overview. Only the diagram on
  screen: the hidden render the client measures sizes in draws everything,
  and an SVG export lifts the class while it copies, so a file always
  carries all the text. Text a product's own views draw follows when it is
  tagged `zoom-name` or `zoom-detail` (`ZOOM_TEXT_CLASSES`, exported with
  `NAME_ZOOM`, `DETAIL_ZOOM` and `detailLevel`).

- **Any symbol can have a caption.** A producer can name what is written
  under a symbol node (`meta.caption`), as hdl-sidecar now does for an
  instance of a library cell it draws as a register or a mux (the
  instance's name: `mux_ccr_m` under its mux). A register still shows its
  label when it has no caption; a gate or a mux without one has none and
  no room for one. The symbol's box takes the caption's row, so the layout
  and the routers keep clear of it, and the body is drawn above it
  (`SymbolGeometry.size`, `bodyHeight` and `isCaptioned`). A sidecar's graph
  payload now passes a port's symbol `pins` through to the document, as the
  plan command's document already did.

- **A wire that is some bits of a port says which.** A producer can say
  that an edge is some bits of the port at one end (`meta.fromSlice`,
  `meta.toSlice`: `7:4`, `3`), as hdl-sidecar does for each operand of a
  concatenation it now wires straight to an instance's port instead of
  through a join or split node. The bits are written at that end as an
  index is (`[7:4]`), and always, whatever the product's edge captions:
  nothing else on the drawing tells those wires apart. Where several such
  wires meet one port end, their labels go one after another along the
  wire, highest bits first, as the concatenation reads.

- **A node holding a graph of its own opens in place.** A producer can give
  a node the graph it is made of (`meta.inner`: `nodes`, and `edges` between
  their pins and the node's own ports; an HDL process and the gates and
  registers it synthesises to). Such a node has a `+` at the start of its
  header; pressed, the node is drawn as a group frame titled with its name,
  holding its inner nodes, and its edges are carried on to the pins they
  reach (an edge into an input goes to each pin the input feeds, one out of
  an output comes from the pin driving it, one through it joins its ends),
  split at the frame as any group's are; the `−` in the frame's header
  closes it. Whether a node is open is saved in the layout file with its
  open bundles (the reserved name `*`, `ToggleNodeOpenOperation.OPEN`).
  Opened, the frame takes the node's place, its members are set in columns
  by depth from its inputs, and the nodes stacked under it move down;
  closed, the node takes the frame's place and they move back; undo and redo
  replay the moves (`model/open-nodes.ts`,
  `operations/toggle-node-open-handler.ts`, `node-open-toggle.ts`). Bound
  for read-only sessions too. A group's title now starts where the view puts
  it (a general text rule centred it on its x).

- **A node can be drawn as a symbol: a gate, a mux, a register, an
  operator.** A producer says what a node is (`meta.symbol`: `and`, `or`,
  `xor`, `xnor`, `not`, `mux`, `register`, `operator`, the last with its glyph
  in `meta.operator`) and which of the symbol's pins each port is
  (`port.pins`). The node is then the IEEE shape (a flat-backed AND, a curved
  OR, an XOR's second back line, a NOT's bubble), a mux's trapezoid, a
  register's box with its clock wedge and its name under it, or a small box
  with the operator: no header, no type under it. Its pins sit on short
  stubs that end on the body's back, the curve's for an OR, in the symbol's
  order: data, then controls (a mux's select below its data), then the
  result; a register's pins are named by what they are (`d`, `en`, `q`), a
  gate's are not named. Sizes and pin rows are `SymbolGeometry`
  (`shared/symbol-geometry.ts`), read by the server to place the pins and by
  the client (`symbol-views.ts`) to draw the body between them; output stubs
  meet the body's front at any height, a register widens for its pin names
  and draws a `clk` pin at its wedge, and the whole box takes the pointer. A
  symbol the platform does not know, or a node with badges (drawn in the
  header a symbol has none of), is drawn as a box. A symbol has no header
  label, so it is not renamed by editing one: meant for a read-only
  producer. hdl-sidecar sends these for a statement that synthesises to one
  cell.

- **Port bundles are drawn as buses.** The ports of one bundle (a producer's
  `port.group`: a channel's payload with its `valid` and `ready`) are drawn
  as one port named after the bundle, and every connection between two
  buses as one wider edge (4.5px against 3.5px; a product sets
  `--workflow-edge-bus-width` to draw it otherwise). A toggle in front of the name opens the bundle:
  its row stays as a header and its members are drawn under it. The edge
  stays one bus edge, drawn from the open header, until both ends are open;
  then the connections are drawn member to member as the producer sent
  them. Every bundle starts closed, and which ones are open is saved in the
  layout file beside the positions (`portBuses`, by node). Any producer that
  sends `group` gets it; today that is hdl-sidecar, so sv-ide and vhdl-ide.
  A bundle of one stays a port, and a bundle whose members sit on both sides
  becomes a bus on each. Opening or closing one is the `dialogram.togglePortBus`
  operation, bound in read-only sessions too: it saves every bundle the view
  shows open (a nested view keeps what it took from its fallback), rebuilds
  the model from the document it was last built from and the positions the
  diagram has now, without asking the producer again, and reroutes the
  node's edges. Undo closes what it opened, in the view it was made in; the
  history before a toggle is dropped unless it is all toggles (layout edits
  are recorded as patches to a model the rebuild replaces). When the layout
  file cannot be written, the choice still holds for the session. A bus edge
  a saved layout has no route for (one saved before buses, or one a toggle
  drew) is routed once the client has measured, and saved, unless the view
  is showing its fallback's layout. Opening a bundle makes its node taller:
  the nodes stacked under it move down with its bottom edge, each keeping
  its gap, and inside a group the group grows and makes the same room among
  its own siblings (`make-room.ts`). Undo, redo, and closing a bundle opened
  in the same editor session move exactly those nodes back, provided every
  one is still where the opening left it and none would land on another
  node; otherwise, and for a bundle opened before, the close leaves the
  room it had. Groups are fitted to their members again after either, and
  a toggle into the state the bundle is already in does nothing.

- **A bundle of the unit's own ports is one boundary node.** The boundary
  nodes of one bundle in one margin (`s_axis_tvalid`, `s_axis_tdata`, and
  the `s_axis_tready` placed beside them) are drawn as one, named after the
  bundle, saying how many ports it holds where a port says its type, in
  place of the first of them, and Go to Source opens that one's
  declaration; it is an input when most of its members are, and its edges
  run the way its arrow points. Its toggle sits between the arrow and the
  name and works as an instance bus's does: open, the node stays as the
  bundle's header, the members are drawn in the rows under it in its
  margin, and what was laid out under it moves down to make room, back
  again on undo or close. Its edges are merged and split by the same rule;
  a wire from one member of a closed bus to another, of the unit's or an
  instance's, is drawn once the bus is open, no longer as a loop on it. A bundle split across both margins is a bus in each; a bundle of
  one stays the port it is. The open state is saved under the bus node's
  id (`bus:wf:<margin>:<bundle>`). A layout saved before the bundle was
  drawn as one stays usable: the bus takes its topmost member's place
  rather than the whole diagram being laid out again
  (`boundary-bus-positions.ts`).

- **What a double-click on a node opens is a contribution point:
  `NodeOpener`** (exported). An opener answers before the platform's own
  definition navigation, or leaves the node to it; one per `id`, the last
  binding winning. The `@viewer` half of the double-click listener (open,
  diff, open with an editor or run a command on a task's last tokens, or a
  path it declares) became the `viewer` opener (#140) and then wfpy-ide's
  code, in its own bundle (endrix/wfpy-ide#29); the stock bundle binds no
  opener.

- **What a product's webview code needs, from the package.**
  `@dialogram/diagram-client` exports `VscodeUi` (the host's quick picks,
  input boxes and commands), `clientBehavior`, `commandId`, `offersRun`,
  `settingsNamespace`, `escapeHtml`, `shortenPath`, the markdown helpers
  (`renderMarkdownSafe`, `renderDocumentMarkdownSafe`, `looksLikeMarkdown`)
  and the agent-output helpers (`isBlock`, `looksLikeDiff`,
  `parseEmbedded`, `formatAgentOutputs`), so a product bundle's own
  contributions import names rather than the package's files by path.

- **Contribution points in the property panel and the annotation wizard, and
  the agent workflow UI as a module of its own.** `AnnotationEditor` (an
  annotation card's own controls, Save's text and merge, a quick-add button),
  `NodeSectionContribution` (Basic Info rows, a section after Annotations
  and one last, preparation before a node draws, in-place updates while the
  model changes, a one-time install) and `AnnotationTemplate` (a wizard
  entry that composes the annotation's text), all exported from
  `@dialogram/diagram-client`. A product binds them in a feature module
  passed to `startStockDiagram({ features })`; each keeps one contribution
  per name or id, the last binding winning, so a product can replace a
  stock one. wfpy's `@tool`/`@agent` editors, agent sections and
  `@tool`/`@viewer` templates moved onto them (#133–#135), then into
  wfpy-ide's own webview bundle (#136, #137, endrix/wfpy-ide#24, #27).

- **A product whose CLI has no `run` says so: `cliRuns: false`.** The
  toolkit then registers no run driver and the chat offers no resume. The
  webview learns it from a derived `clientBehavior.runDriver` (like
  `chatBackend`; `resumeAtStep` is now derived with it), and a diagram with no
  run driver behind it shows no Run, Stop or edge toggle in the palette
  header and no Agent Tools switches in the property panel, all of which
  called the driver's commands. That covers ndf once it opts out, and today
  chisel-ide and the library-mode mlir-viewer, whose Run invoked a command
  nothing registered. sv and vhdl keep theirs: `hdl run` simulates through
  it.
- **A product's own webview bundle starts the stock diagram.**
  `startStockDiagram({ features })` (`@dialogram/diagram-client/stock-starter`)
  is what the stock bundle runs, with the product's feature modules loaded
  after the stock views and feature UI; the stock entry is now that call with nothing added,
  and its bundle's stylesheet is byte-identical. A sidecar product names its
  bundle with `clientAssets` on the `createSidecarDiagramProfile` input, as a
  hand-assembled profile already could.
- **Selection trace** (`clientBehavior.selectionTrace`, opt-in): selecting a
  node draws every path through it, what leads to it in green and what it
  leads to in blue, and fades the rest; after mlir-viewer's trace highlighter.
  A path crosses group frames through their boundary ports, at any depth, every
  piece of a cut edge drawn. The walk reads the diagram left to right: a wire
  drawn back to the left, a handshake's `ready` or a loop's feedback, is
  walked against its arrow, so a netlist's ready wires do not make a cycle of
  every two neighbours and the trace follows the data as far as it goes. A
  wire is read by where its two nodes stand, not their ports, so two nodes
  that overlap across the page do not turn it. On a cycle that remains, the
  trace is cut to the node's direct neighbours, since reachability would
  light the whole diagram. A selected
  edge draws all its pieces and its two ends; a selected container, what feeds
  it and what it feeds, leaving its members as they are. Drawn as GLSP
  feedback, so it survives a relayout or an edit.

### Changed

- **`PropertyPanel.showViewOverSurface` is `showViewWhileNothingShown`.**
  It also draws a view's facts where the product asks for them
  (`clientBehavior.viewFactsWhileNothingSelected`, see Added), so the old
  name no longer said what it does. A product's panel that overrides it
  overrides the new name. `selectionChanged` reads the deselected elements
  GLSP passes it as its third argument.
- **A chat's session opens in the agent's CLI as a hand-over.** The terminal
  button of a chat typed the agent's resume command while the chat's own
  agent went on holding the session, so two clients had it at once. Codex
  refuses the second one ("thread ... already has an active writer"), and
  with `claude` and `opencode` the session was written to from two sides.
  The button now stops the chat's agent first and then opens the terminal.
  The chat says that its session continues in the CLI and sends nothing
  meanwhile; its **Return to chat** button closes that terminal, starts the
  agent again and loads the session into it. What was said in the CLI is in
  the agent's memory, not in the chat's transcript. Nothing is handed over
  for a chat the agent has had no turn in (the CLI has no session to open),
  or for a connector without a `resume` command, whose id is copied as
  before. A run agent's session (the button of a firing) opens as before,
  since its agent has ended.
  - A click while a turn is running opens nothing and stops nothing: the
    chat says "Not opened: a turn is running" and that the session can be
    opened once the turn has ended or been stopped. The panel refuses its
    own turn, and the host a turn of any chat of the window.
  - The chat's agent is one process for every chat of the window: the
    others are disconnected for as long, and nothing starts the agent
    meanwhile (a panel, a task, the diagnosis command). The return starts
    the agent that was stopped, in its folder. Each other chat is loaded
    again where it is next used: its opening, its next message, a change of
    its mode or its model.
  - A connector set otherwise during a hand-over is followed once the
    session is back, not while the CLI holds it. A chat with the agent the
    connector named before is not handed over: the CLI of the agent running
    cannot open it, and the chat says so.
  - A chat with no message yet is not kept by an agent that writes a
    session at its first message (Codex). Its first message after the
    return is not sent: it goes back to the composer, the chat says that
    the agent did not keep it, and sending again starts a new chat. A chat
    with messages that the agent cannot load again stays, and its message
    goes back to the composer.
  - If the agent does not stop, it is killed; if it has not ended even
    then, no terminal is opened onto it and the chat offers the return.
- **`/untangle` in every product's chat.** It no longer needs a producer
  that can write a port order: wherever the diagram's tools are on and the
  platform's diagram module serves the diagram (wfpy, CalPy, SV, VHDL,
  pyCircuit, NDF), the agent untangles and the person applies or discards. Applied, a definition's port order is
  written into its source where the producer takes it (a sidecar with
  `reorderEntityPorts`, wfpy), and kept with this diagram's layout
  otherwise, no file changed. The card says which: the orders kept with the
  layout, by definition, then the files written, each with its
  definitions; its button reads **Apply** when no file changes.
  - The untangle tools and its Apply are the platform's
    (`@dialogram/diagram-server/untangle/*`), in read-only diagrams too. A
    product writes an order into its source by binding a
    `SourcePortOrderWriter` (`SOURCE_PORT_ORDER_WRITER`); the sidecar
    toolkit binds one where its profile has a sidecar.
  - `/untangle` is the platform's chat command, no longer the edit
    capability's: a profile without an edit backend has it too
    (`assembleChatRuntimeConfig`'s `platformCommands`).
  - A product serving its diagrams with a diagram module of its own
    (`serverDiagramModule`, mlir-viewer) gets neither the command nor the
    tools: its module registers no untangle Apply, lays out without Free
    Ports and keeps no layout file (`DiagramMcpModuleOptions.untangle`,
    `platformChatCommands`).
- **A port order the diagram draws is kept with its layout.** The order a
  Free Ports layout, or an untangle applied, gives a definition's ports is
  saved in the diagram's layout file (`portOrders`, one record for the file,
  by definition) whenever the layout is saved, and the model is built in it:
  after a reload the ports are on the same rows and the routes still end on
  them. A definition drawn in the source's order again is let go; an order
  that no longer names the definition's ports (one added or renamed since)
  is not used. Layout Diagram, and every layout but Untangled and Free
  Ports, now keeps the ports in the order they are drawn in, so the order
  outlives the layout after an edit; Untangled puts them back in the
  source's order, as before, and the save lets the kept order go. An
  untangle applied to source (wfpy) keeps no order in this diagram's layout
  for what it wrote, so a later edit of the source's order is drawn here.
  An open bus moves with its members, and is one place in an order
  open or closed; a cell drawn as its symbol keeps its pins where the
  symbol has them, under Free Ports too. Each untangle try starts from the
  drawing the untangle began on.
- **The chat starts opencode 2 with its Code Mode off.** opencode 2 puts a
  session's MCP tools behind one `execute` tool: the model writes a script
  that calls them and reads only what it prints, so a picture a tool
  answers with (`diagram-png`, `untangle-start`, `untangle-try`) never
  reached the model. The `opencode acp` the chat spawns now carries
  `permission.execute: "deny"` in `OPENCODE_CONFIG_CONTENT`, so the tools
  are offered as themselves and their results reach the model whole. It is
  set on the chat's own process only (and the `opencode serve` that one
  starts), and added to a value the user already has; a value that says
  `permission.execute` stands, and one that does not parse as JSON (opencode
  also reads JSONC) is left as it is, with a line in the log. The layer is
  read after the opencode.json files, so a `permission.execute` set there
  gives way to the chat's. opencode 1.x, which has no Code Mode, an opencode
  whose version cannot be told, and the other agents are not touched; an
  opencode connector without the HTTP API is asked its version too. The
  setting `dialogram.chat.opencodeCodeMode` (default off) leaves Code Mode
  on. A
  per-server `codemode: false` is not open to the chat: opencode's ACP
  adapter keeps only a server's url and headers.
- **Free Ports gives the instances of a definition one port order.** The
  layout chose each node's port order on its own, so two instances of one
  task or workflow could show the ports the source declares once in two
  orders. The instances of a definition (its name, its file and its ports)
  now share one order: each port at its mean place among the orders the
  probe found for them, the instances with more edges weighing more; the
  other nodes' ports are then ordered again around those, except on the
  largest diagrams. A graph option, `dialogram.portOrders`, gives a
  definition's order outright, side by side, by its name or its full key
  (a task may have an input and an output of one name). On the
  speculation flow (four instances of each of five definitions) this is 173
  crossings, against 150 with each node in an order of its own, 236 under
  Untangled and 253 under Layout Diagram.
- **`model/edge-crossings.ts` counts the crossings of a laid-out diagram**,
  out of the port-order test, and `render-svg` prints them for each layout
  it renders.
- **An annotation card's Save sends what changed.** An editor that merges
  (`mergeArgUpdates`) used to send every argument the card held, the
  defaults it was given and filled in included, so a Save wrote them all
  into the file, and a field cleared in the card stayed in the source.
  Save now sends `argUpdates`, the arguments set or edited since the card
  was drawn, and `argRemovals`, the ones the source has that the card
  showed and cleared; a Save that changed nothing sends nothing, and its
  button says "No changes". The server passes `argRemovals` on to the
  producer's `mergeDefinitionAnnotationArgs` only when the producer
  declares `features.mergeArgRemovals` (wfpy from huawei-csl/wfpy#79);
  another gets the updates, and a warning says which arguments stay.

- **A long name breaks onto lines in its header.** Past 200 px a node's name
  breaks between words onto up to three balanced lines, and the header grows
  taller instead of the node wider (`header-lines.ts`, `wf:headerLines` on the
  name label; the ports and the family's mark move down with it). A sentence
  for a title, as an NDF clause has, made a node three times as wide as its
  neighbours: picorv32's trap document is 30 % narrower, its pipeline 31 %. A
  name that needs more lines widens them rather than being cut; a name with
  no spaces (an identifier, a module) stays one line.
- **A header's name is sized as it is drawn.** The name was drawn at 12 px
  (`.sprotty text.sprotty-label` outranked the 11 px of `.header-label`) and
  sized at 7 px a character: a capital is nearer 9, a lowercase letter 6.5, so
  `ENABLE_REGS_DUALPORT` ran under its badges and a sentence was sized too
  wide. It is sized character by character from widths measured in Chrome
  (the widest of the fonts a webview falls back to), at the 12 px it is drawn
  at, which both rules now say. Nodes with a long lowercase name get a little
  narrower, those with a capitalised one a little wider.
- **The layouts are in a Layout submenu.** The canvas's background menu
  had five layouts in a row; it now has one "Layout" item opening Default
  Layout (what was Layout Diagram: the product's `defaultLayout`, else the
  boundary flow), Compact, Serpentine Mesh, Untangled and Free Ports. The
  items' ids and actions are unchanged. The context menu draws a menu
  item's `children` as a submenu, opened on hover, click or the right
  arrow and placed on the left when the window has no room on the right;
  it used to draw them flattened under their parent.
- **The node list's button sits under the chat's, above the hierarchy's.**
  It sat under the hierarchy's, and putting it there pushed the hierarchy's
  button and every one above up a place: a click where the hierarchy's had
  always been opened the node list. Above the hierarchy's, it moves only the
  chat's, which stays at the top of the stack. The hierarchy's button is
  placed under the node list's when there is one (`NODE_LIST_TOGGLE_ID`),
  under the chat's otherwise.
- **A run never starts above the workspace folder, and every start of a
  product's CLI starts where a run does.** The run root is the workspace
  folder that holds the file (the innermost, where folders are inside one
  another), and the file's own folder when no workspace folder holds it or
  no folder is open. It used to climb from the workspace folder to the
  nearest `.git` or `package.json` above it, up to `/`: with dotfiles kept
  in a `~/.git`, a project with no marker of its own ran in `~`, and a
  `/tmp/.git` someone planted moved a `/tmp/job` run to `/tmp`. A file
  outside every folder ran in the first workspace folder, or above it. A
  marker between the file and its workspace folder never moved a run, and
  does not now: below the workspace folder nothing changes. A file named by
  the path a symbolic link leads to is in the folder opened through that
  link, though VS Code matches it by name alone.
  - The `cli-plan` graph export (the plan, the hierarchy export, the plan
    for a child's node identities, and the chat's graph from the plan)
    started the CLI wherever the extension host was started, and a status
    source's `cli(args)` in the file's own folder. Both now start it in the
    run root, as a run and `runCli` do, so a product's CLI finds the same
    files from each. The sidecar still starts at the file's Python package
    root, which an import of the file needs.
  - A plan and a hierarchy export are kept per folder they started in: a
    workspace folder opened since moves the run root, and the file is
    planned again from there.
  - The model source's plans read the CLI setting for the file's folder, as
    a run, `runCli`, the chat's graph and a status source already did; they
    used to read the window's setting alone. The `-m <module>` form is as it was: a
    plan, the chat's graph and a status source add it for every file, a run
    and `runCli` for a Python source only.
  - A file outside every workspace folder that is itself a link to a file
    in one runs in that folder. Links are followed only where VS Code finds
    no folder for the file: a file it counts as a folder's, by the path it is
    named by, runs in that folder.
  - A CLI whose folder is gone (the file's folder removed or renamed under
    an open diagram) says so, `failed to start: the folder it starts in,
    <folder>, does not exist`, rather than Node's `spawn <command> ENOENT`,
    which reads as a command that is not installed.
- **The members of a bus opened on a register are named by the field each
  carries.** A register's pins are named by what they are (`d`, `en`, `q`),
  and a register of a bundle (chisel-ide's signal view) has a `d` and a `q`
  per field: opened, its bus was a column of `d`s that said nothing. The bus
  is named by the pin most of its members are on first (the `d`), and
  placed by it; each member is
  named as its port is, and one on another pin says which, the pin set
  apart before the name (*en* `valid`), so no name can be taken for it. A
  tie between pins goes to the one a register lists first, so the order of
  the fields does not move the bus. The members stay under their bus,
  ranked with it and then by their own pins. A bus is never at the clock's
  wedge, whatever its members are on: it and they are on the rows, in its
  rail, and a member on another pin says which (*clk* `tick`); only a port
  of the register's own on `clk` is at the wedge. The body is as wide as
  the longest names side by side, with the rail each member's name has in
  front of it. A register's names are estimated as they are drawn, the pin,
  a 4 px gap and the name (`portLabelParts`, one helper the server and the
  client share), by columns, a wide character two; every other estimate is
  as it was. Before it is measured, a register's pin name is placed by one
  estimate of its box, slot and all, on the server and in the client
  (`estimatePinLabelBox`). All of this is of a symbol's pins: every other
  port, and every bus of a node that is no symbol, is sized, named and
  placed as before.
- **The Problems panel names the product a graph diagnostic came from**: the
  profile's `displayName` ("LEF/DEF Viewer", "SystemVerilog IDE"), where it
  said `workflow` for every product. The display name because it is the one
  name every profile has that is written for a reader, and the one that
  heads the product's own output channels; `glspClientName` is a protocol
  identifier, and `chat.fullName` names the chat. Threaded to the server as
  `createWorkflowGlspVscodeServer({ diagnosticSource })`; a host that gives
  none gets `workflow`, as before. A Problems filter typed as `workflow`
  no longer matches.
- **The outline's words.** A view says "1 node", not "1 nodes", and a
  producer may name what a row counts (`countNoun`, `{ one, other }`). A
  group says its count once: a detail that only repeats it ("Parts 182 …
  182") is taken as the count and not shown again, and `count` says how
  many a group holds when it lists fewer. A list cut short says how much of
  it is listed ("200 of 268", "The first 200 of 268 are listed"), where its
  tooltip used to say it nests itself or is too deep, which is what a view
  cut short means and still says.
- **The outline sizes against the canvas.** It is at most half as wide as
  the canvas and no wider than the canvas left of its button, where it was
  half the window: with the property panel docked in a narrow editor it
  covered the canvas. Fit and Center leave room for it when it is open
  (below), and the canvas it is measured against is the one they frame and
  `freeArea()` reports: the diagram's container, less the platform's
  overlays listed once in `canvas-overlays.ts`.
- **Center keeps the zoom, for every product.** The Center command set
  zoom 1, which means nothing in particular to a product whose units are
  not the graph's pixels, and threw away the zoom a reader had chosen; every
  other centre (a link followed in the panel, a node revealed) already kept
  it. A product that mutated the `CenterAction` in flight to get this can
  stop. The first view, when it is a centre, is still at zoom 1.
- **Center puts the content in the middle of the free area**, as Fit does,
  rather than in the middle of the canvas, under the palette's edge or an
  open outline. Content that fits the canvas but not the free area stays on
  the canvas, a margin inside its edge, as near the free area's middle as
  that allows: a 1000 × 500 diagram on a 1200 × 800 canvas would otherwise
  have lost its left 42 pixels past the edge, to keep its middle left of the
  palette. Content wider than the canvas covers its whole width, and content
  taller than it its whole height, as near the free area's middle as that
  allows: a 1250 × 500 diagram on that canvas loses 50 pixels past the left
  edge and reaches the right one, where keeping its middle left of the
  palette would have cut off 167 and left 117 of the canvas empty on the
  right.
- **Fit and Center leave the chat card and an open outline clear** when the
  content fits the area they leave; content that does not stays on the
  canvas, under them if need be. Fit avoided the palette, the canvas's
  buttons, the breadcrumb and a floating property panel, but put content
  under the chat and under the outline, the platform's own included.
- **The first view is done once, when it can be right**: when the canvas has
  a size and the content has bounds (a surface's included, which may come
  after the model). It was a centre two frames after every model set,
  Sprotty's empty placeholder root included. If the reader moves the view
  first, theirs stands.

- **A wire outside the viewport is not drawn**, as a node outside it is
  not; one within a few pixels of it still is, since its arrowhead and its
  caption reach further than its route. Of a diagram's thousands of wires
  most are out of sight, and every pan and zoom draws the model again; the
  hidden render, which measures, still draws every one (`routeInView`).
  Export as SVG copies the diagram on screen, so the file holds the wires in
  sight, as it has always held the nodes in sight and no others.
- **A large source is read once while it stays as it was.** A diagram's load
  asked several things of its source's whole text, each a read of the file:
  its hash for the plan and hierarchy caches, the units it declares, what
  they are to each other, where the one shown is written. For a file of a
  megabyte or more each answer is now kept, by product, for as long as the
  file's size, modification time and inode stay the same (`file-memo.ts`);
  a smaller file is read every time, as before. What is kept is an answer:
  a read that failed is asked for again at the next load, and nothing of the
  editor that first asked is held. A 414 MB netlist's diagram
  loads in a quarter of a second after its first open, where every load
  took fifteen.

- **A feedback loop is highlighted where the drawing runs back.** The
  server put the platform's highlight on one edge per loop, the one that
  pointed backwards in an order of its own (Eades–Lin–Smyth), worked out
  apart from the layout's cycle breaking: in a CPU's core, of `cpu → mul`
  and `mul → cpu` it marked `mul → cpu`, drawn left to right, while the
  layout drew `cpu → mul` back. The server now marks every connection on a
  loop (`ON_LOOP`, the two nodes in one strongly connected part, with its
  ends in `LOOP_ENDS`), and the client highlights one that runs against the
  flow, its target left of its source (`feedback-direction.ts`): after a
  layout, exactly the edges the layout reversed; after a drag, the wires
  that run back. An end on a node stands at its node's middle, as the
  selection trace reads it (`standsWhereItsNodeDoes`, shared), so two
  nodes stacked one under the other are not told apart by their ports. A
  return wire (out of a port on the west or into one on the east, as a
  handshake's `ready`) is on no loop, so a straight handshake pipeline
  shows none. A piece cut at a group's frame goes by the whole connections
  it carries (`LOOP_ENDS` holds a pair per connection), and is feedback
  when any of them is, whichever comes first. A loop on one node, and a
  connection the producer declares (`meta.feedback`), are highlighted by
  the server whichever way they are drawn, as before. `findFeedbackEdges`
  is gone for `findLoopEdges`.
- **The state an automaton starts in has a second outline, not a dot and
  an arrow.** The mark came from where the state had the most room, and in
  a crowded automaton that was among the lines and labels. The outline is
  drawn 3px inside the state's own, with its corners, and stroked as the
  state is, selected or hovered too; it takes no room. Gone from the shared
  package with the mark: `initialMarkDirection`, `initialMarkOf`,
  `INITIAL_MARK`, `INITIAL_MARK_REACH_PX`, `AutomatonGeometry.away` and
  `automatonBounds`' third argument. A group's initial mark (the first
  stage of a pipeline) is unchanged.
- **An automaton is spread until its labels are clear.** The layout made
  room beside a line for that line's labels only, not for every line
  through the same room: a state that eleven transitions leave was drawn
  with labels on labels, on states and on the chips of its stubs. The
  server now draws the labels and chips where the client will
  (`automatonClutter`) and lays the automaton out wider, up to five times
  (`AUTOMATON_SPREADS`), until nothing lies on anything and a line runs
  through one label in ten at most (`clearEnough`), or until spreading
  further gains nothing; the least cluttered wins, a crossing weighing as a
  label lying on something. A line through a state it does not join counts
  as a crossing, and the server draws from the same inputs as the client
  (`automatonGeometryInputs`: a state that lists steps has its pill
  corners). The gap between the automaton's components is spread too, and a
  label is tried against 23 points of each curve, not 11. A stub's labels may go beside its chip or past it, not only
  beside its short stroke, where a label wider than the stroke lay back on
  its state. A diagram whose states have saved places keeps them: Auto-Layout
  lays it out anew.
- **A selected state traces one transition each way.** With
  `clientBehavior.selectionTrace`, a state of an automaton (`node:state`)
  draws the transitions into it and the states they leave from upstream,
  the transitions out of it (one that stays in it too) and the states they
  reach downstream, by the transitions' own direction; no transition is
  turned by where its states sit, for any trace. It was traced as any
  node: an automaton is all cycles, so the trace fell back to the direct
  neighbours, and read them left to right, which an automaton laid out
  from the top down is not.
- **The trace leaves what a selection's links keep in sight as it is.**
  Selecting something whose links are drawn (a variable's row) traced it
  as any node and faded the transitions and states its links lead to.
  Everything the links keep in sight is now in the trace's scope, and what
  both fade is at the links' 0.1, the stronger of the two.
- **The rest of the diagram all but disappears behind a selection's
  links.** While links drawn on selection are shown, every node and edge
  that is neither selected, at a link's end, held by one of those (a group
  a link leads to), nor an end of one of those edges (a transition's two
  states, through a group's frame to the other part of an edge cut there)
  is drawn at a tenth of its opacity (`wf-focus-faded`, put on by a vnode
  postprocessor, `SelectionFocusPostprocessor`), and comes back enough to
  read under the pointer. It was the diagram's edges only, at 0.3, and
  every state, port and row stayed as it was. A node that holds nodes
  never fades, an edge in error or on the selection's trace neither, and
  a transition kept in sight draws the line it shares with others between
  the same two states. A selection with no links (a state) fades nothing.
- **A row a selection's link leads to is tinted, not outlined.** Selecting
  a transition, or anything else with links drawn on selection, outlined
  each node at a link's other end with a box drawn 3 px outside it. The
  boxes of rows of a list (the state variables an action uses) stood on
  each other, crossed, and the link ended at the box rather than at the
  row. A row at a link's end now has its background tinted
  (`list-row-linked`, the editor's focus colour mixed into the row's
  fill), and the link meets the row's own edge; another node is outlined
  as before, and so is a row that is not drawn. The root's view works out
  what the selection brings up once a render, before the nodes are drawn
  (`noteSelection`); a row's view asks it and marks itself
  (`markLinkEnd`), and the drawing over the diagram outlines every end
  that did not.
- **The Transitions group is in the palette only of a view that takes
  transitions.** It was in every editable palette, where nothing could
  draw one, and hidden by CSS in read-only views that took none.
- **`state` is a node kind of its own.** A node of kind `state` is a state of
  an automaton (see Added): a pill with its name and nothing else, its
  `meta.lines` not drawn. A producer that sent another kind of node under
  that kind (a state variable) sends it under another (`variable`).
- **A read-only view's root panel says what the view is.** With nothing
  selected, a view the producer marked read-only (`graph.meta.readOnly`) is
  titled View and shows its facts, without the sections of what it could
  not edit (annotations, parameters, input and output ports). Every
  read-only view has it: an NDF overview and an ASL unit's view too.
- **A symbol's pins are drawn as wide as the wires.** The short stub from
  a gate's, operator's or register's body to each pin was a 1.5px line
  stopping at the node's edge, half a port short of where the wire ends:
  a thick wire narrowed into a thin one with a gap on the way out. The
  stubs are now as wide as a wire, with square ends: an input's from the
  border its wire's arrowhead points at, an output's out to its port's
  outer rim, where its wire begins (`SymbolPins.eastEnds`), so the wire
  goes on into the symbol unbroken. They stay the symbol's colour. A
  wire's width is one variable, `--workflow-edge-width` (3.5px), which the
  edges and the stubs both read.

- **Opening or closing a bus, or a node in place, lays the view out
  again.** The node changes size and which ports it has, and a layout made
  for the old one no longer fits: pushing the nodes under it down and
  rerouting their edges left the rest of the view crossed and crowded. The
  whole view is now laid out as Layout Diagram lays it out (with the
  product's `defaultLayout`), and scrolled so the bus or node pressed stays
  where it was on screen (`ToggleAnchor`). Undo and redo put back the layout
  the view had before and after the toggle, exactly, without laying it out
  again. A product that wants the old behaviour sets `toggleLayout:
  'make-room'` (`StorageRuntimeOptions`, the extension API and the sidecar
  profile).

- **A bus's toggle is a smaller dot.** The `+`/`−` dot of a bus port, and
  the one beside a bundle of the unit's ports, is 10px across instead of
  12px (`PORT_BUS_DOT_RADIUS_PX` 6 → 5), about the size of a port's own dot,
  so it no longer stands out from the node's other ports. Its box, and so
  where its edges end, shrinks with it.

- **Ports are dots.** A node's port is drawn as a circle on the node's
  edge, ringed in the editor's background so the edge running into it stays
  apart from it, as a group frame's dots are, instead of a rounded square
  whose stroke told input from output (the side and the edge's arrow
  already do). The geometry, anchors and the `port-shape` class products
  style are unchanged. A bus port is a larger dot with its toggle inside,
  `+` or `−`, in place of the square toggle in front of its name.

- **Ports sit centred on the node's border**, as a group frame's dots sit on
  the frame, instead of outside it; a bus port's box is its larger dot,
  centred on its row, and keeps that offset when the Free Ports layout
  reorders a side. A port's name is 3px from its dot, not 1px
  (`PORT_LABEL_GAP_PX`), on the row's whole pixel beside a bus too; nodes
  are 4px wider for it, so a saved layout packed edge to edge may touch.
  Saved routes are re-snapped to the new anchors on open. How a port's name
  is sized and placed is one shared copy (`port-label-geometry.ts` in
  shared, `port-labels.ts` on the server) for the model, every submit, the
  bounds pass and the client.

- **Breaking for a product that showed the agent workflow UI from the stock
  bundle: it no longer loads it.** The `@tool` and `@agent` annotation
  editors, the agent sections of a node's panel (Skill row, Agent Tools, live
  Agent Context), the wizard's `@tool` and `@viewer` templates and the
  handlers of the server's skill and agent-preset answers were wfpy's, yet
  every stock-bundle product showed the editors, the header's "Add @tool" and
  "Add @agent" and the templates. They are wfpy-ide's code now, in its own
  webview bundle (endrix/wfpy-ide#24, #27). sv, vhdl, ndf and
  calpy get the plain annotation card and only the wizard's "Custom
  annotation…"; none of them has `@agent` nodes, so Agent Tools, the Skill
  row and Agent Context never appeared for them. The stock bundle is 141 KB
  smaller. Ship in the 0.9 release (above).

- **Breaking for a profile that relied on the defaults: the Entities palette,
  navigation and the source MIME type are the product's.** The tool-palette
  provider no longer hard-codes wfpy's five rows (Task, Tool, Agent, Viewer,
  Workflow) or, behind `useAlternateEntityPalette`, calpy's two (Actor,
  Network): Entities are the profile's `entityPaletteItems`, in its order, and
  a profile with none shows no Entities header. `useAlternateEntityPalette`
  and `platformEntityItems` are deprecated, accepted and ignored. The Python
  navigation engine, and the Python caller scan behind "used by", run only
  for `navigation: 'python'` (the default is `'none'`), and the source goes
  to the agent as `text/plain` unless the profile names a MIME type. sv, vhdl
  and ndf set all three already; wfpy-ide (endrix/wfpy-ide#23) and
  streamblocks-ide (streamblocks/streamblocks-ide#9) declare them now. Ship
  those first; the release that ships this bumps the API to 0.9, so a
  product built for 0.8 fails the version check instead of silently losing
  its palette.
- **One declaration of the webview's behaviour flags, the command ids and
  the in-process chat tool.** `DiagramClientBehavior` (with
  `AcpConnectorInfo`), `DiagramCommandIds` and `InProcessChatTool` live in
  `@dialogram/shared`; the API re-exports them, the toolkit's
  `SidecarClientBehavior`, `SidecarProfileCommandIds` and `RegistryChatTool`
  are the shared types (the product-facing behaviour is
  `ProductClientBehavior`, the shared type minus the four fields the platform
  derives), and the webview reads them instead of its own copy. The test that
  kept two hand-written twins in step is gone with the second twin.
  `scriptInterpreterCommands` is deprecated: nothing reads it.
- **One sidecar transport.** Six places each spawned the sidecar, wrote the
  request and parsed the answer with their own wording and deadlines: the
  invoker behind every diagram edit, the chat's `invokeSidecarOp` and
  `exportWorkflowGraph`, the model source's graph export, the openability
  probe and the raw `sidecar.send` command. `sidecar-transport.ts`
  (`invokeSidecar`) is the one: every request runs from the file's Python
  package root with it on `PYTHONPATH` (before, the chat's requests did and
  the diagram's own edits did not), the answer is the whole output when it is
  one JSON document and its last line when the sidecar logs above it, and a
  process failure is reported as the child-process module describes it, with
  the op and the sidecar's stderr. `exportWorkflowGraph` is gone: the export
  is an op like the others. The graph-export op has one
  default, `exportGraph`, which every sidecar answers to (the model source
  used to pick `exportNetworkGraph` or `exportWorkflowGraph` by acquisition
  strategy and ignore the product's `exportOp`; it now sends the product's,
  and `SidecarRuntimeConfig` carries it).
- **An operation module brings the MCP tools of its operations.**
  `DiagramOperationModule.configureMcpTools` (add-only) is the seam; the
  diagram MCP module binds what the profile's modules offer instead of naming
  `create-task-type` itself, and that tool now lives in the sidecar toolkit
  beside the handler that serves it, so every sidecar product still offers it
  and a library-mode consumer without the handler no longer advertises a tool
  it cannot run. A read-only diagram offers no mutating tool at all
  (create-nodes, create-edges, modify, delete, save): nothing handles them
  there. The chat's fallback "skill", wfpy's own tool list and nouns sent to
  the agent of any product whose profile named no skill, is gone: such a
  profile gets the framing alone. The diagram-tool hint names the platform's
  tools and "whatever further diagram tools are listed", no product's.
- **One entity-node renderer.** The actor, external-actor and network views
  drew the same body (the sized rect, the run ring, the family's icon or
  image, the children, the type footer) three times over; `renderEntityNode`
  draws it once and each view names only its root classes. The three view
  classes keep their names (a product extends `ExternalActorNodeView`).
  `findNodeIdByGraphId`, the lookup of a diagram element by a producer's id,
  is one function (`producer-ids.ts`) for the outline, the property panel
  and the headless renderer, with one rule where the three differed: the
  producer id wins (a diagram id is a label, which another node's producer id
  may equal), a direct hit must be a node, the first in document order. The
  renderer's layout table is the Layout menu's own, so its Untangled now
  pins the declared port order as the editor's does.
- **One copy of each toolkit helper.** `server/source-files.ts` holds
  `fileExists`, `findPackageRootForFile`, `withPythonPackageRoot` and
  `collectPythonFilesUnderRoots` (the analysis, the create-node handler, the
  graph export and the run driver had their own); `server/python-text.ts` is
  the home of `countParenDelta`, `escapeRegExp` and
  `stripPythonCommentsAndStrings`; `normalizeWorkflowReferenceName` replaces
  the two `unqualifyName`; the run driver resolves the CLI command through
  `getCliInvocation` like the server (a blank setting now means the default,
  as it does everywhere else). `normalizeSourceUriKey` is one function, in
  `@dialogram/diagram-server/server/uri-keys`, for the host, the server and
  the toolkit; the webview keeps one copy of its own, browser-bound. The
  parity test that kept two copies aligned is gone with the second copy.
- **One layout snapshot for every handler.** The six handlers that lay nodes
  out or route edges each carried their own copy of "walk the model, key the
  nodes and the routes, save": eight `collectNodePositions`, eight
  `collectEdgeRoutes`, five signature helpers, four snapshot/restore sets,
  about 1,400 lines, drifted. `diagram-server/src/server/layout-snapshot.ts`
  holds them once (`collectNodePositions`, `collectEdgeRoutes`,
  `movableNodeIdsIn`, `snapshot*ById`, `restoreUnselectedLayout`,
  `persistLayout`), and `persisted-edge-routes.ts` exports the route-key and
  anchor helpers it always had. Every handler keys a saved route the same way
  (endpoint signature, AST path where it repeats; four keyed by path alone,
  which the loader read through its fallback). Reset Routes and the reroute,
  which noted their save under a model-state key nothing read, now leave the
  layout meta alone on purpose: lowering "has persisted edge routes" would arm
  the bootstrap reroute that redraws what was just cleared.
- **A sidecar profile names what is its own; the toolkit derives the rest.**
  `SidecarProfileInput` no longer requires the command ids, the operation
  kinds, the GLSP client identity, the CLI and sidecar setting keys, the
  eight run-driver setting keys, the undo suffix or the scope argument: each
  is derived as every product spelled it by hand (`<glspClientName>.glsp.<command>`,
  `<prefix>.sidecar.edit`, `<prefix>.createEntityPort`, `glsp.<name>`,
  `cliCommand`, `sidecarCommand`, `runOutputDir` and the agent-tool keys,
  ` (<key>)`, `workflow`), and a value the product gives wins
  (`resolveSidecarProfileInput`, `resolveSidecarCommandIds`). A product's
  profile can lose about half its lines; one that keeps them all is unchanged.
- **Three command ids and three chat fields are deprecated**, accepted and
  ignored: `createAgentToolPolicyFile`, `chatAddViewerEditor` and
  `chatAddViewerTask` (nothing registers them), `chat.name` and
  `chat.operationPrefix` (nothing reads them), and the toolkit input's
  `mcpEnabledSetting` (the rollback lever is `dialogram.chat.useGlspMcp`).
- **The chat offers no node-creation slash command the profile did not name.**
  The built-in `/create-task`, `/create-agent`, `/create-viewer` and
  `/create-workflow` fallback is gone; every sidecar product names its own
  `chat.nodeCommands` already.
- **After a drop, the routes an edge cannot keep are drawn by libavoid, with
  the edges on one port as one shared path.** The layout draws the edges into
  a port as a trunk; the built-in router gives every edge its own channel and
  drew a comb, and libavoid did the same because every edge on a port was
  started at its own staggered point. Now they start at one point and
  libavoid keeps them on one path for as long as they go the same way, a
  trunk with a junction. The half-nudge kink the stagger was for is taken
  out after routing. libavoid is the router from now on; the built-in one
  remains the fallback when libavoid is unavailable or cannot solve an edge,
  the choice for a reroute of every edge in a diagram of more than 200
  edges, and available throughout with `WORKFLOW_DIAGRAM_ROUTER=manhattan`.
- **The edges of a node being dragged are not drawn while it moves.** They
  come back as soon as a route for the node's new place is in the model, as
  a schematic editor redraws a block's nets after it is placed; before, they
  trailed the pointer on their old routes and jumped at the drop. A move by
  arrow key hides nothing, and a cancelled drag draws them again at once. A
  node held still mid-drag keeps its edges hidden: a drag with no move for 5s
  is taken as one that never finishes. A bounds pass mid-drag, which draws
  the server's model in the hidden layer with the node still at its old
  place, no longer draws the edges again for the rest of the drag. A route
  that reaches the ports is drawn the moment it arrives, inside the drag's
  settling window too, instead of a client route that is swapped out
  later. If no route arrives the edges are drawn as they were: after 1.5s,
  plus 25ms an edge hidden and 6s at most, since a dense node's routes take
  the router longer.
- The server logs one `[dialogram perf] reroute` line per reroute it
  persists: edges kept, edges routed, the router and the time taken.

- **The Java ELK server is rebuilt on ELK 0.10.0, and elkjs is pinned to
  0.10.0**, so a graph lays out the same on either engine; before, the
  server's ELK 0.8.1 put some graphs' nodes in another order than elkjs 0.9.3.
  The server's source, recovered from the shipped jar, now lives in
  `elk-server/` (Maven, `mvn package`) under the EPL-2.0 only, as before, its
  licence now inside the jar too; wire format unchanged (the gzip-framed
  socket mode included). `test/elk-server-parity.test.ts` lays two real
  documents out on both engines and requires them to match. **Products must
  rename the jar they copy and name in their profile to
  `elk-server-0.3.0-all.jar`**, and the server now needs **Java 17** (ELK 0.10
  is built for it); without it layouts stay on elkjs, as before.

### Fixed

- **A first view drawn before the webview had its size is done again.** A
  model built quickly (a small MLIR file) could be drawn while VS Code had
  not yet sized the webview's frame, an iframe's default 300 × 150, and the
  first view was fitted or centred on that canvas: two small functions
  opened at zoom 0.05 in a corner. A first view done on that canvas is now
  done once more when the frame takes its size, unless the view was moved in
  between. Other canvas changes leave the view alone, as before.
- **Another view of the same unit gets its own viewport.** Picking a
  unit's other view (`wf:view`) kept the zoom and scroll of the view left,
  on a drawing they were not chosen for. It now gets the first view, and
  the view left is where it was when it is picked again.
- **A layout record that cannot be written is said once, in one line.** In
  a folder that cannot be written, every save of the layout (the first
  layout of a view, a move, a view option) logged "Failed to save layout
  file" as an error with its stack. It is now one warning per file, with
  the path and the reason (`EACCES`, `EPERM`, `EROFS`, `EEXIST`, `ENOTDIR`,
  `EISDIR`), said again only after a write there has worked. Any other
  fault (a full disk, an I/O error, content that cannot be written) is
  still logged as an error with its stack, at each save. The diagram works on as before, holding in memory
  what a profile that keeps no record holds (the open bundles, the held
  states, the view options) and not the positions moved, the routes or the
  port orders.
- **A Codex session opens in Codex.** The button that opens an agent's
  session in its own CLI knew a command for `claude` and `opencode` and none
  for `codex`: it only copied the id and said that codex has no command to
  open a session. Codex has one, `codex resume <id>` (the id is an argument
  of its `resume` subcommand, there is no option for it), and `codex-acp`
  keeps Codex's own session id as the ACP one, as the two other adapters
  do. The known connector now carries `resume = "codex resume {sessionId}"`.
  A connectors file still sets its own command or clears it with
  `resume = ""`. Codex opens a session that has had a turn, and for one
  client at a time: the chat's own session is handed over first (see
  Changed).
- **The edges inside a workflow instance are drawn from the run it nests.**
  A nested workflow answered by a past run (wfpy's
  `child(instance="wf-out/<run>")`) runs nothing when its parent runs, so
  the parent's runs record nothing inside it. Stepped into from the parent,
  the view took the latest run of any workflow on the trail, the parent's
  once it had run, and none of its edges showed a token. The producer's
  `meta.workflowInstance.run` is now carried on the node
  (`WorkflowDiagramMetadata.RECORDED_RUN`) and on the crumb a drill-down
  adds (`recordedRun`). A view at or below that crumb is drawn from that run,
  with its instance paths measured from the crumb (`recorded-run.ts`). That
  covers the tokens on its edges, its agents, and the run picker, which
  lists that run alone, whatever run is the latest or chosen for the parent.
- **`/untangle` in a view navigated into another file's workflow.** In
  place, the editor of `jpeg_flow.py` drew `place.py`'s workflow, and its
  session drew `place.py`: the untangle tools asked for a chat open on
  `place.py`, found none, and `untangle-propose` failed ("No chat panel is
  open on this diagram"); the try was never put to the person, and
  `untangle-end` found no session after the turn. A session now names
  itself to the chat by its GLSP client id, and the host puts the card in
  the chat of the file the editor showing it was opened on
  (`DiagramChatTarget`, `diagram-chat-routing.ts`); its follow-ups go to
  the same chat. `/untangle` acts on the session of the editor whose panel
  sent it, whatever file its view draws: each chat message carries its
  diagram's client id (`ChatCommandContext.diagramClientId`).
  - `/untangle` names the session in its prompt: an agent whose tool
    schemas load on first use (Claude over ACP) called `untangle-start`
    with no `sessionId` first, and failed.
  - The other chat commands still act on a diagram of the chat's file
    (`diagramToolSession`'s `anyView` is `/untangle`'s alone).
- **A run's glow is on the instance that runs, in a view of a nested
  workflow.** An instance at the top, or in a sibling workflow, running
  under a name an instance of the view also has, lit that one: an agent
  that had received nothing glowed. A running instance with a path from the
  run's root is now placed as a failure is (`nodeInView`, which
  `errorInView` reads too): on the node of the view it is in, itself or the
  nested workflow holding it, and on none when it is not under the view. One
  the run gives no path is matched by name, as before.
- **A nested workflow's inputs and outputs are not taken for instances in
  it.** When a run's active instance is not drawn in the view, the nested
  workflow that holds it lights up, found by the names of its nodes. Those
  names included its input and output nodes: a child with an input named
  like an instance running in another child matched too, and then neither
  lit up, or it lit up for an instance it does not hold. The search reads
  instances only (`isBoundaryNodeKind`, beside `isBoundaryNodeType` in
  `@dialogram/shared`).
- **The Running agents bar beside the outlines.** The bar and the outlines
  (the hierarchy, a product's node list such as Viewers) open in the same
  corner beside the button lane, and an open outline covered most of the
  bar. The bar now moves left of the open outlines when the canvas has room
  for it (narrowing to no less than 240 px), and back when they close; the
  outlines say when they open, close or move (`dialogram.floatingPanels.moved`).
  Where there is no room it stays where it was, under the outlines.

- **Two editors of one workflow file both keep their live run.** The live
  overlay was watched once per file, and closing one of two editors of the
  file stopped the watch for the other: its nodes stopped following the run.

- **Stopping a run's stream throws nothing.** Stopping the client of a run's
  event stream while its request waited for a response destroyed the
  request after its listeners were gone, and the "socket hang up" it emitted
  was an uncaught exception in the extension host.

- **The chat starts on opencode 2.** The chat ran `opencode acp --hostname
  127.0.0.1 --port N` so that the process would also serve opencode's HTTP
  API, which the chat uses for a turn's message id, undo (revert) and redo
  (unrevert). opencode 2 takes neither flag ("Unrecognized flag: --port"),
  so the agent exited and the chat had nothing to talk to. The chat now
  reads `opencode acp --help`: a help that offers a `--port` option is
  opencode 1.x, run as before; one that cannot be read falls back on
  `opencode --version`, and when neither tells, the chat starts without the
  flags and leaves undo off. Otherwise `opencode acp` runs with no flags, and the
  HTTP-only calls go through `opencode api` to the user's opencode service,
  which shares the sessions' storage and asks for its password; `opencode
  api` signs in by itself. The routes are opencode 2's: the user messages
  (`/api/session/{id}/message?type=user`, followed page by page), a staged
  revert with its files (`revert/stage`, `files: true`; the next prompt
  commits it, as before) and its
  clearing for redo (`DELETE …/revert`). opencode 2 undoes only the files
  under the session's folder (the diagram document's); a file the agent
  wrote outside it stays as it is after an undo.
- **A first message sent with no chat open stays on screen.** The panel
  sent it, the host made a session for it on the way, and the panel cleared
  its transcript for that session, taking the message away while its answer
  streamed in below nothing. Now the panel asks for the session first
  (`chat.createSession` with `ask: false`: no name asked, the next default
  one), shows "Creating session…", and sends the message once the session
  exists, as it sends a "Fix with AI" task's. Until then another message
  waits in the composer and "+" asks for no second session; a chat picked
  meanwhile wins, and the waiting message goes back to the composer, as it
  does when the session does not come (name prompt cancelled, an error, the
  agent gone). A session made with "+" no longer shows a turn still running
  in the chat left. A message sent with no session (`sessionId: null`)
  makes one on the host rather than going into its current session.
- **A chat is the machine's, not the window's: a local window and a
  Remote-SSH window on the same folder see the same chats.** Sessions and
  their transcripts were kept in the window's `workspaceState`, which VS Code
  keeps on the client under the window's URI. A Remote-SSH window (another
  client, another URI) found none of the chats made at the desk, and the desk
  none of those made over SSH, though the agent, which runs beside the files,
  held them all. They are now kept where the agent keeps its sessions, on the
  machine the extension host runs on: a file per session in
  `dialogram/chat/<product>/` under `$XDG_DATA_HOME` (`~/.local/share` by
  default) on Linux, `~/Library/Application Support` on macOS and
  `%LOCALAPPDATA%` on Windows (`DIALOGRAM_DATA_DIR` overrides it), readable
  by the user alone. Each change
  (a message, a rename, a mode) is a line appended to it, so two windows on
  the same chat keep each other's turns. A chat deleted in one leaves a mark
  and is never written back by the other, which says so if a message is sent
  to it. A
  window reads the list again when it shows it, a session when it opens it,
  and both when it is come back to (focus), so a chat made, continued or
  deleted in one window shows in the other. A chat that cannot be kept (a
  folder not writable) is said once and stays in the window. What an older
  Dialogram kept in `workspaceState` moves there on first use, from each
  client. The folder follows the agent's: a Flatpak VS Code, which gives its
  extension host (and the agent it starts) a data folder of its own, keeps
  its chats apart from an SSH window's, as the agent keeps its sessions.
- **The chat's Plan and Build are what the agent runs.** A session opened
  again after a reload showed Build whatever it was in: the client dropped
  the agent's answer to `session/load` and recorded a default. It now takes
  the mode the agent says, else the one stored, and a session is in the mode
  last chosen for it: an agent that says another (opencode takes the mode of
  the session's last message) or says none is told, and one that cannot be
  keeps its own, which the panel then shows (the choice stays stored). A
  message runs in the mode it was sent in: an agent holding another is told
  before the prompt. A reply is tagged with the mode its message was
  sent in, though the mode is switched while it runs, and a restored reply
  with that of the message it answers (it had none). The mode shortcuts were
  Ctrl+Shift+P and Ctrl+Shift+B, which the webview also hands to VS Code: its
  Command Palette or build tasks opened over the chat and took what was typed
  next. Shift+Tab in the composer switches the mode now. The Plan placeholder
  says "diagram", not "workflow", and the "/" hint shows only where there are
  commands.

- **An edit drawn on the canvas shows without the file watcher.** An edit a
  product's producer writes itself (a connection, a node, a rename, a
  delete) changes the file on disk, and the editor applies nothing: the
  diagram was reloaded only when VS Code's file watcher reported the file
  changed. A watcher can report nothing (a machine out of inotify
  instances gives every new window one that does not), and the edit was
  then written and not drawn until the diagram was reopened (ndf-ide, a
  refinement drawn on the canvas). The command stack now tells the host
  which files an edit's producer wrote and what they hold
  (`createWorkflowGlspVscodeServer({ outOfBandWrites })`), and the host
  reloads the diagrams they affect, with the watcher's wait so a burst of
  edits is one reload. The watcher's report of the same write, when it
  comes, finds the text written and reloads nothing more; one that finds
  other text reloads as before. A file open with unsaved changes is left to
  the live preview, as the watcher leaves it.
- **An edit the producer wrote is undone without the file watcher.** Undo
  (and redo) first checks that the file is as the edit left it, and asked
  the editor's copy of the file. That copy catches up with a write made on
  disk only when VS Code's file watcher reports it, so with a watcher that
  reports nothing (a machine out of inotify instances) the copy still held
  the text before the edit, and every undo of an edit the producer wrote
  was refused: "Cannot undo 'Create Connection' because the document
  changed outside the diagram" (ndf-ide, a refinement drawn on the canvas).
  Where the copy holds no unsaved change and is not the file's text, undo
  and redo now ask the file on disk, put it back there, and tell the host
  to reload the diagram as of a write the producer made; elsewhere they go
  through the editor and save, as before, and so does a file in another
  encoding than UTF-8. A file changed on disk by something else, its line
  breaks included, is still refused, and so is one whose copy holds
  unsaved changes. An undo of several files that cannot write one puts
  back those it wrote and does nothing. Checked against the editor's copy,
  a file that differs from the edit's text only by a byte order mark or its
  line breaks is no longer refused, and the editor is no longer given the
  mark as text.
- **A connection drawn to a port with an arrow in it ends there.** An
  arrowhead is drawn over the port it points at, its tip on the port's
  centre, and it took the pointer's events: the click that should end a new
  connection on such a port hit the arrow, and the edge tool, finding no
  connectable element under the pointer, ignored it, so the connection
  never ended (ndf-ide, a refinement drawn to a clause already refined).
  An arrowhead now takes no pointer events; the edge is still found along
  its line. A click on an arrowhead now reaches what it points at, the port
  or the node, in every tool: an edge is selected, hovered or reconnected
  by its line.
- **A connection's role reaches its line.** The server's `edge-role-<role>`
  class landed only on the edge's outer group (`.sprotty-edge`), while the
  line is drawn in the `.workflow-edge` group inside it, beside `selected`
  and `hover`. A product stylesheet that styled lines as
  `.workflow-edge.edge-role-x` matched nothing: ndf-ide drew every edge as
  the same grey line, whether it refined, verified or blocked, and
  chisel-ide drew its channels, wires, clocks and resets alike. The edge
  views give the line group the role classes too, so both
  `.sprotty-edge.edge-role-x .workflow-edge` and `.workflow-edge.edge-role-x`
  reach it. The selection trace's colours win over a role colour that gives
  way to the selection (chisel-ide's and ac-ide's outranked them), and give
  way themselves to the pointer and to the run's last token.
- **A nested workflow instance's edges show that instance's tokens.** Two
  instances of one workflow, or two workflows that name their actors alike,
  have edges with the same ends (`p.Out --> Out`), and the overlay took the
  token of whichever run record with those ends came last: in a view of one
  instance, every such edge showed what the other carried, at the end of the
  run and at each step of the queue trace, and the node list's rows did the
  same (double-clicking a viewer there opened the other instance's file). A
  run record of a nested instance now says the instance it is in
  (`instancePath`, instance names from the run's root), and a view reads only
  its own instance's records: the canvas those of the instance the
  navigation trail leads to, the node list those of each row's instance,
  both measured from the run's root, also when that is a workflow further
  down the trail run on its own (its error is placed the same way). A run
  none of whose records says an instance shows as before.
- **The chat's button is in the floating stack whenever there is one.** The
  navigation moved it there only when it drew after the button was made;
  a button made after the last draw stayed on its own, fixed where the
  stack's lowest button is, over the debug button. It now joins a stack
  that is already there, at its top.

- **The chat card resizes as fast as the pointer moves, and by its sides
  too.** The drawer eased toward each new height over a quarter second, so
  while the top edge was dragged it trailed the pointer, by 170 px after
  25 moves; a drag now turns that transition off while it lasts. Each drag
  also started 12 px off (the drawer was measured with its padding and set
  without), and a release outside the webview, which never reaches it, left
  the drag on: the card went on resizing when the pointer came back. A
  drag now ends at the first move with the button up, or when the webview
  loses focus. The card's sides and top corners resize it too, both sides
  at once since it is centred, and its width is kept beside the drawer's
  height (`chat-resize.ts`). A closed drawer hides its top handles, so a
  drag there no longer overwrites the saved height. Dragging the floating
  property panel by its header lost a release outside the webview the same
  way, and now ends the same way.

- **Over a surface that hears clicks, the property panel opens on the
  view's own properties.** A product that draws the diagram on its own
  surface and answers its clicks (#203) opened with "Select an element to
  view properties" in the panel, and the reader had no gesture to replace
  it: the double click on the background that shows the root's properties
  elsewhere is the surface's there, so only a surface selection cleared with
  Escape brought them. The panel now shows them from the first model on,
  while nothing is selected and it shows nothing else, whether the surface
  mounts before that model or after it, and follows the models after it. A
  node or a surface selection in the panel is never replaced by them because
  a model came, a click on nothing still keeps what the panel shows, and
  nothing is reported as selected, to the chat or to a profile's selection
  hooks. Text being typed into a field of the panel is kept: the view's
  properties are drawn once the focus leaves it. A product without a
  surface, or with one that hears no clicks, sees the hint and the double
  click as before.

- **A field the producer marked editable was listed twice in the property
  panel** where a product shows instance parameters: once in the Fields
  section with its choices, once more as free text.

- **A group's ports are where they were when a saved layout is opened
  again.** A boundary port's saved route was looked up by its edge's id,
  where a route is saved under its edge's ends when the edge names them:
  such a port went level with the member it leads to, not where its route
  crossed the frame. And two ports with no saved route that lead to one
  place went on one spot: the second now goes under the first.

- **A child process's output keeps a character split between two reads.**
  `runChildProcess` added each chunk as a string, so a UTF-8 character the
  pipe delivered in two pieces became two replacement characters. Output is
  now decoded as a stream.
- **A deadline longer than about 24.8 days no longer stops a child at
  once.** Node fires a timer set beyond 2^31-1 ms after 1 ms; a longer
  deadline, given or from the graph-load setting, now waits the longest a
  timer holds.
- **Every diagram editor of a file is refreshed, and closing one leaves the
  other working.** The editor provider kept one client per file: the
  editor opened last took the entry, and the first of them to close deleted
  it. With a diagram split ("View: Split Editor Right" makes a second
  editor of the same file), the first editor stopped hearing saves as soon
  as the second opened, and closing either left the other deaf to saves,
  changes on disk, live previews and a run's overlay; the profile's
  `postToWebview` and `dispatchToWebview` reached nothing. Editors are kept one by one, each with the view it shows
  (which graph, which crumbs), and what is the file's (the overlay watch)
  goes with its last editor. A save, a change on disk, a live preview, a
  refresh, a run's overlay and a product's post reach every editor of the
  file, each refreshed to its own view; a load's words go to the editor
  whose load it is (they went to whichever had the entry). A view option
  the reader turns in one editor is shown in the other; an outline page
  goes to the editor that asked for it, and nowhere once that editor has
  closed; a row the product reveals is shown in each editor of the file,
  once (`seams-two-editors.test.ts`). What goes to one
  editor (opening a graph by name, Export as SVG, the grid, layout on
  demand, the chat's edit session) goes to the active one, or else the one
  used last. A run's replay goes to the editor that has just opened, not to
  the one that saw it live. A chat reply goes to the panel that spoke last,
  and to the other once that one's editor has closed, where it went to a
  webview that was gone.
- **The API's documentation says what crosses `activateDiagramProfile`.**
  `api.ts` said that the functions in a profile's `chat` (tools, context
  providers, slash commands) were safe only in library mode and never
  populated over the API. They are passed through as written, and called:
  every extension runs in the one extension-host realm and the profile
  object is handed over as it is. Only DI objects do not cross, and the
  boundary refuses them. A test calls each through the extension's own
  `activate()` (`chat-functions-over-api.test.ts`).
- **The READMEs give the API version as 0.8.0**, where they still said 0.4.0.
- **Fit and Center frame what is drawn.** A label a node's view leaves out
  (its name, drawn elsewhere or not at all) and a compartment of a node
  drawn as a symbol still have bounds, laid out for a box they are never
  drawn in, and Fit framed them: off-centre and zoomed out for nothing. What
  the hidden render, where GLSP measures, did not draw under a parent it
  drew is now left out, with all it holds. When that would leave nothing (a
  view that draws what it holds in its own markup, not through the render
  of each child), everything is framed, as before.
- **The first view no longer lands twice.** The centre of Sprotty's empty
  placeholder model could land after the real model's, so a diagram opened
  centred, then jumped.

- **The refresh command refreshes the view that is on screen.** Navigating in
  place, that can be a workflow in another file than the editor's document.
  The command (`commands.refreshDiagramModel`, a product's "Refresh Diagram"
  and whatever it redraws a diagram with) asked the editor's document for the
  nested view's name and trail: a view that document does not have, refused by
  a producer that reads one file at a time and drawn as a different view, under
  a different layout and one crumb deeper, by one that does not. It asks the
  file the view is of, as a save already did.
- **A refresh never changes which view an editor shows.** A caller may name
  the view it means (the diagram's own controls do). That name was sent as the
  view to show: it undid a navigation that was still on its way, and could move
  an editor to a view another editor was on. It is taken only where the editor
  has no name on record.
- **A refresh named by a file reaches the editors that show it.** A view names
  itself by the file it is of, and the command looked that file up as an
  editor's document only: the refresh of a nested view of another file (the
  diagram's own queue-trace toggle, a product's refresh of the file it has just
  worked on) reached nobody, or the editor opened on that file and not the one
  that asked. Every editor opened on the file or showing it in place is asked,
  each for the view it has.
- **A graph opened by name in a diagram that is already open is its root.**
  The open command on an open editor (the way a product moves between the
  graphs of one file) sent the name with the trail of the view that was on
  screen, and did not record what it had opened. The new view was filed under
  the old crumbs, and the next save went back to the view before. The request
  carries a trail of the view itself, which starts the crumbs over, and the
  editor remembers it as what it shows; the run on record for another graph is
  dropped, so the next save does not send it
  (`WorkflowEditorProvider.refreshFromHost`, `hostRefreshTarget`).
- **A view the host puts in an editor that exists already is on record.** A
  definition opened from another editor, into the editor its file already had,
  is asked for by the host, and the record of what an editor shows was written
  only when the diagram asked: the next save refreshed the view before it
  (`recordHostView`). Not for an editor the open has just made, which asks for
  its own first view.

- **A source too large for a text document opens as a diagram.** VS Code does
  not hand a file over 50 MB to extensions as text: `activeTextEditor` is
  absent while the file is on screen, and `openTextDocument` rejects it. The
  open commands asked both, so on such a file (a generated circuit of a
  processor with an accelerator is 64 MB) they said to open a file first, to
  someone looking at one. A command with no argument takes the active tab's
  file when no diagram or text editor is in front (`activeSourceUri`,
  `tabSourceUri`), and a file refused as text for its size, and only for
  that, is a target (`ResolveDiagramOpenTargetOptions.fileSize`). A diagram is
  drawn from the file by its producer and never needed the text document.
  Where the text is needed it is said instead of thrown: a rename answers
  that nothing was renamed, and a source with no diagram to show says it
  could not be opened as text either.
- **A double-click that opens a node's source shows the editor the file
  already has.** The opens of #165 went through the extension's own
  handler; a double-click on a node with no diagram behind it
  (`doubleClickOpensSource`: an actor's action or function, say) or on a
  node that stands for a file sends only the file and the line, which no
  branch of that handler took, so GLSP's own handler showed it in the
  diagram's group: a second text editor of a file open in the group beside.
  The handler now takes that open too, at the line, through `inPlace`
  (`plainOpenOptions`).

- **A transition no longer flickers under a pointer near its line or
  label.** The 12px stroke that catches the pointer beside a transition's
  line was narrowed to 2px while the edge was hovered, by the edges' own
  hover rule, which outranked it: a pointer a few pixels off the line was
  then off it, the hover ended, the stroke widened under the pointer again,
  and the edge flickered at the screen's rate. The reach keeps its width.
- **Two states of a layer are no longer drawn touching.** A line that
  skips a layer passes it between two of its states, and ELK kept them
  only 10px each side of it: the line and its labels lay on both. They keep
  half the room from it that they keep from each other.
- **A frame takes no forbidden cursor and no opacity.** A group, an if or
  a foreach is marked `read-only`, and `.workflow-node.read-only` gave it
  `cursor: not-allowed` and `opacity: 0.8`. Both passed to every node it
  holds: the pointer showed a forbidden sign over members that can be
  selected and edited, and they were drawn fainter. The rule is gone.
- **An edge between ports of any id can be edited.** The model read an
  edge's ends only from port ids of the `node:` and `wf:` forms, so an
  edge of a producer that names its ports otherwise (CalPy's
  `n:<node>:p:<port>`) named neither end: delete, capacity, reconnect,
  duplicate and paste all left it out, and Delete on one did nothing. An
  end the id does not name is now read from the port's owner in the
  document: the instance's label and the port's name, or the port's name
  alone on the network's own inputs and outputs. A port name with colons
  of its own stays whole, and a bus end (`bus:<node>:<bundle>`) is read
  from its node.
- **A connection the producer refuses says why.** Drawing one that the
  producer did not write ended without a word; its reason is now shown
  ("The connection was not made." when it gives none), to a person only:
  a connection an agent asks for (`headless`) fails without a word.
- **A connection moved where the producer will not make it stays where it
  was.** A reconnect takes the connection out, then makes it at its new
  end; refused there, the connection was gone, and the edit not undoable.
  The file is now written back as it was, the reason is shown ("The
  connection was not moved." when it gives none), and no edit is kept. A
  reconnect made is undone from the file the producer wrote, read on
  disk.
- **An edit refused no longer keeps Undo from the edits before it.** In
  every product, an edit of the source that wrote nothing (the producer
  refused it, a prompt was dismissed, or it wrote back the file as it was)
  still went on the undo stack: a node or a connection created, a
  rename, a reconnect, a paste, a duplicate, a property, a delete, a
  transition. It could not be undone, and on top of the stack it kept Undo
  from reaching any edit below it; it also emptied Redo and marked the
  diagram dirty. A refusal is only known once the edit has run, so the
  command stack now decides, after running it: a command that says it
  changed nothing (`changedNothing()`, which both workspace-edit commands
  answer) is not kept, and the stack is left as it was
  (`WorkflowCommandStack`, bound by `WorkflowDiagramModule`). Undo undoes
  the last edit that wrote, and Redo still redoes what was undone. An edit
  the producer writes itself is judged by the file on disk before it ran
  and after, not by the editor's document, which lags what was written
  out of band (or holds what is not saved). Several operations sent as one
  (`CompoundOperation`) make a `CompoundCommandThatMayChangeNothing`
  (`WorkflowCompoundOperationHandler`): dropped when none of them wrote,
  and undone past one that was refused; a GLSP `CompoundCommand` of parts
  that all changed nothing is dropped too. An edit applied in the editor's
  document is kept, whatever it did.
- **A delete refused partway keeps the undo of what it took out.** In a
  network view, a selection whose node, edge or port the producer refused
  to take out stopped there and threw away the snapshot of the file: what
  it had taken out before the refusal was gone from the file and could not
  be undone, and the rest of the selection stayed. A refused one is now
  kept, as a refused transition is, with the producer's reason shown (or
  "The node was not deleted.", for an edge or a port the same), and the
  rest goes; what was taken out is undone as one edit. A producer that does
  not answer (it could not start, timed out, crashed) stops the delete
  there, said once. Selected edges go first: a node taken out takes its
  edges with it, so an edge selected with its node was asked for when
  already gone, and refused. Cut takes connections out first too.
- **A cut in a read-only view takes nothing out.** Cut asked the producer
  to delete every node, edge and port of the selection that was not itself
  marked read-only, in a read-only view too, where a delete asks nothing:
  in a CalPy actor view, cutting a state variable had the sidecar rewrite
  the actor's file (with the same text) before it refused. A cut now takes
  out what a delete of the selection would (`mayRemove`, which both ask):
  in a read-only view nothing, since the transitions a delete may take out
  there are not cut. What a cut takes out is known before a command is
  made, and a cut of nothing makes none; the selection is still copied.
- **A delete of nothing that can be deleted is no command.** Delete on a
  selection of only what is kept (a read-only element, an edge with no
  ports, a line inside a group that several edges share) made a command
  that wrote nothing, and it went on the undo stack. What a selection
  deletes is now known before a command is made, and one that deletes
  nothing makes none. (A command that cannot be undone on top of the stack
  keeps every edit below it from being undone.)
- **A graph the ELK server cannot lay out stays on elkjs.** The server has
  the layered, force and mrtree algorithms; a graph that asks for another
  (an automaton placed by stress) went to it under `engine: 'elk-server'`,
  failed there and fell back to elkjs with a warning, on every layout. It
  now goes to elkjs from the start.
- **A view no longer falls back to the structure on a refresh.** The host's
  refresh (a keystroke or a save in any source file, a run) repeats the
  file, the name and the trail of what is shown, and named no view: a
  synthesis view, or any other, was replaced by the unit's structure under a
  breadcrumb that still said the view. The view is now taken from the
  trail's last crumb when the request names none and is for that crumb's
  unit.
- **A wire into a closed bus of the unit's ports runs the way it does.** A
  bundle of the unit's ports that mixes directions (a handshake's `data` and
  `valid` in, its `ready` and `space` out) is drawn as an input, and every
  edge at it ran the bus's way: closed, `ins_ready <= not Full` was drawn
  as an arrow from the bus into the inverter's output. An edge whose wires
  all run one way now runs that way, as it does once the bus is open; the
  bus's arrow still decides an edge whose wires run both ways.

- **Zoomed out, an operator symbol no longer disappears.** The rules that
  hide text by zoom named classes alone, and a node's own group carries
  classes of the same names: an operator symbol's is `symbol-operator`,
  the class of its operator's text, so the whole node was hidden below
  50%. Every rule now names the element it hides (`text`, or the `g` of a
  badge or an edge's pill), and a test keeps it so.

- **A product's node families reach the editor.** A sidecar profile's
  `nodeFamilies` went to the server, which classes the nodes, but not to
  the client, which draws a family's mark and colour from
  `clientBehavior.nodeFamilies`: sv-ide's, vhdl-ide's and ndf-ide's nodes
  had no icon and no colour in the editor, while the headless renderer,
  which feeds both, drew them. The platform now tells the client the
  families the server classes nodes with, for every profile, unless the
  product names others in `clientBehavior` (wfpy-ide does).

- **A diagram whose nodes share a label draws.** A node's id was its label,
  and an HDL producer labels an expression node with the expression: the
  same expression on two ports (`{tid, tpl}` into two RAMs,
  `mul_result[63:0]` four times) gave two nodes one id, and the client
  refused the whole model, drawing nothing (`tlu`, `sparc_exu_div` and
  `eth_miim` in sparc64soc). The first node to carry a label keeps it as its
  id, in the document's order, and later ones take the producer's id, so a
  named node's saved position survives a duplicate added later
  (`model/stable-ids.ts`). An edge's From and To show the nodes' names, not
  their ids.

- **A diagram whose node has two ports of one name draws.** A port's id was
  its node's id and its name, and a name can repeat on one node: a
  concatenation reading one net twice (`{lead0, lead0}`), an expression
  reading the net its port is named after (`.rdy(rdy != 0)`), an assignment
  reading its own target (`q = rst ? d : q`). The client refused the whole
  model; 17 of 253 sparc64soc modules drew nothing, the top level `W1`,
  `lsu`, `sparc_ifu` and `fpu_div_frac_dp` among them. Where a name repeats,
  the first output keeps it (the first input, when none is an output) and the
  others number it, `div_lead0[5:0]#1`; a name no other port on the node has
  keeps the id it had (`stablePortNames` in `model/stable-ids.ts`).

- **The selection trace follows a model rebuilt under the same selection.**
  Its classes were worked out once, on the model the selection was made on,
  and put back by id on every model after: elements a rebuild added (the
  member edges of a bus just opened) were neither traced nor faded. The
  feedback now carries the selection and works the classes out on each model
  it is put on.

- **The palette creates nodes, and the property panel adds entity ports, in
  every product's diagram.** Both handlers accepted only a `.py` source, so a
  Verilog, VHDL or NDF diagram answered a palette drop with nothing. Like every
  other handler that writes to the source, they now ask only that the model
  has one.
- **Copy then paste re-creates the copied elements.** Copy wrote the entity's
  name as `entityName` with its source text, while paste looked for `name` and
  `typeName`, so a copied node pasted as nothing; cut and duplicate already
  wrote the paste shape. One payload now lives in `@dialogram/shared`
  (`DiagramClipboardPayload`, `parseClipboardPayload`,
  `clipboardDataFromPayload`), written by copy, cut and duplicate and read by
  paste and the webview's post-paste selection. The server's
  `clipboard/py-clipboard` module is gone; its builder is
  `buildClipboardPayload` in `clipboard/clipboard`.
- **A pasted or duplicated connection joins the pasted copies**, not the
  entities it was copied from, which used to get a second wire while the copy
  stayed unwired. The pasted name follows one rule, `nextFreeName` in
  `@dialogram/shared` (`add`, then `add2`, `add3`), on the sidecar side and in
  the webview, which predicted `add1` and so never selected the pasted node.
  A paste with nothing to paste says so instead of doing nothing.
- A layout change still on its 500 ms debounce timer when the window closes
  is written out: the host flushes every diagram's pending layout saves on
  deactivation.
- **The running ring and the queue sizes no longer blink through a run.** The
  runtime writes `run.wf-viewer.live.json` at every firing and the server
  re-reads it every 400ms, so now and then it read the file halfway written,
  took that for no run at all and fell through to the previous run: the ring
  went off, the previous run's queue sizes came on, and the next read put
  things back. A run-output file that does not parse is now read as it last
  did (the queue trace too), and from the end of a run until its record is in
  `run-log.jsonl` its last live overlay stands, as finished, where the
  previous run showed for a moment.
- **The eye on the palette, off, takes the run's tokens and queue sizes off
  the edges.** It took only the step counter away: the carried colour, the
  token pills and the sizes stayed, so it looked as if it did nothing. The
  nodes keep the run's state (the ring is the live run, with its own
  setting). A queue size the trace no longer has is taken off the edge too.
- **Moving a node no longer scrambles its edges.** The layout routes the
  edges together, so edges into one port share a trunk. After a move the
  server routed the moved node's edges anew, each on its own and each in its
  own channel, so the trunk came back as a comb of parallel lines with a
  knot at the port, and the picture drifted from the layout with every
  nudge (a move counts from 4px, and an arrow key on a selected node is a
  move). Now an edge keeps its route and only its ends follow the ports, at
  any distance, not just under 5px as before; the router runs only for an
  edge whose kept route would not do: a straight edge with no bend to
  carry, a stub that would turn back through its node or shrink under 8px,
  a segment that would run through a node. An edge is rerouted for a node that moved onto
  it only when the node covers it, not when it came within the router's
  padding, and only the node that moved counts, not the one at the far end
  of its edges.

### Removed

- The `workflow.*` legacy-settings shim: the three core chat settings are read
  from `dialogram.chat` directly, the extension no longer contributes the dead
  `workflow.chat.enableMcpTools` key, and a session store written under
  `workflow.sessions` before the rename is not migrated any more (every
  release from 0.1.0 to 0.8.0 performed that migration on first open, so only
  a workspace never opened with any Dialogram build still holds one). Twelve
  SessionManager methods nothing called, the deprecated `ChatSlashCommand`
  type, the webview's port-label debug toggles and the `clientDebug.inlinePing`
  / `inlineConfig` messages no host handler answered, the `chat.setModel` and
  `chat.getStatus` message aliases the panel never sent. The sidecar toolkit's
  package index names only what products import (the profile assembler, the
  API type and the input literal's types); its unused `mcp` input and
  `clearSidecarCapabilitiesCache` are gone. `SidecarProfileInput.mcp` was
  optional and read by nothing, but a profile literal that still spells it no
  longer compiles: drop the line (the chat tools are always on).

### Tooling

- `scripts/render-svg` places port labels as every submit in the editor does
  (`placePortLabels`, now shared), so a render shows names where the editor
  does rather than where ELK left them.

- `scripts/render-svg --open <node:bundle>` draws a bundle open (repeatable;
  `<node>:*` opens all of a node's, `*` every one), so each state of a bus
  can be rendered and looked at headlessly.

- `scripts/render-svg --select <id>` selects an element (the diagram's id or
  the producer's) as a click would, so a selection trace can be rendered and
  looked at headlessly.

## [0.8.0] - 2026-10-24

What a producer of document-like diagrams needs: group containers, facts,
header badges, links and editable fields in the property panel, outline rows,
read-only views, a status overlay, edge kinds on connect, captions once per
trunk, and the Java ELK server for large graphs; plus the headless renderer
and a faithful SVG export of running nodes. (#90-#107)

Every addition is opt-in and the exported API only grows, but the minor bump
is deliberate: a product that uses any of it needs this platform, and
compatibility is exact major.minor while pre-1.0. **Consumers must raise
`EXPECTED_DIALOGRAM_API_VERSION` to `0.8.0`** in their `extension/main.ts`, or
the platform refuses to load for them.

### Added

- `DiagramProfile.clientStylesheets` (and `SidecarProfileInput.clientStylesheets`):
  a product's own stylesheets, absolute paths, served into the webview after
  the platform's own stylesheet, stock bundle or `clientAssets` alike, each
  file's directory added to the resource roots. The platform already writes
  `<kind>-node`, `edge-role-<role>` and the family classes on what it draws;
  this is where a product says what they look like, without composing a webview
  bundle of its own for one stylesheet.
- Group containers. A producer puts a scope of kind `group` in its document
  (`subgraphs: [{ id, kind: "group", label?, parent?, nodes? }]`), and the
  nodes that declare that scope, or that it lists, are drawn inside a labelled
  frame; a group whose `parent` is a group nests inside it. The members and
  the layout direction are untouched: the container only says the members
  belong together, and the layout keeps them together. The platform learns
  nothing from the grouping; what a group is (a layer, a domain, a stage) is
  the producer's business and shows only in its label.

  A group is drawn and laid out the way mlir-viewer draws a nested region: a
  tinted body, a header band carrying the label, the members below it, laid
  out on their own (`SEPARATE_CHILDREN`) so the frame stays tight around them.
  An edge that leaves or enters a group is cut where it crosses the frame, at
  a boundary port (`port:group-boundary`), one piece per level; edges reaching
  the same member through the same frame share the way in. The stretch
  between frames keeps the edge's id, arguments and caption, and deletes the
  edge; a piece several edges share lists them (`wf:edgesOf`) and is not
  deleted on its own. Every piece stays at the root of the model, so saved,
  restored and rerouted routes keep their absolute coordinates.
- A dragged member of a group stays inside its group: the bound
  `IMovementRestrictor` refuses a position outside it, and a drop there is
  not committed. A group's area is open to the right and downwards: a member
  dragged that way takes the frame with it (the server grows the group, and
  any group around it, to fit, and the ports on its right-hand side follow).
  Past the left edge or under the header is refused. Members of other
  containers (a control structure's branch) move as freely as before.
- A Facts section in the property panel. A producer lists what it knows about
  a unit on a node's `meta.facts` (`[{ label, value, markdown? }]`, and on
  `graph.meta.facts` for the unit shown); the panel shows them as `Facts (n)`
  under the identity header, one read-only row per entry in the producer's
  order, label on the left and value on the right. An entry with
  `markdown: true` has its value rendered as Markdown, as a block under the
  label, through the same sanitizer the chat uses but as CommonMark (a single
  newline joins the lines, so a document's wrapped prose reads as a
  paragraph rather than breaking at every column). No label is special and
  nothing is interpreted; an entry without a string label and value is
  dropped on the way in. Carried on `wf:facts`.
- Header badges. A producer puts short marks on a node's `meta.badges`
  (`[{ text, tone? }]`, `tone` one of `neutral`, `info`, `warning`, `error`,
  `neutral` when absent or unknown); the node's header draws them as pills,
  right-aligned, in that order, and the node is sized so they never cover the
  name. The text is the producer's word and the platform reads nothing into
  it: a modality, a status, a count, whatever a reader must see without
  opening the panel. Carried on `wf:badges`.
- `SidecarProfileInput.readOnly`: a profile whose diagram is a projection of
  a file drawn by the CLI, with no sidecar and nothing to edit. The assembled
  profile's `edits` is `'read-only'` and `supportsElementCreation` is `false`;
  the toolkit spawns no sidecar (no capability or openability probe, no
  create-node type listing, no sidecar graph export when the plan fails), so
  `graphAcquisition` must be `'cli-plan'` and `sidecarCommandSettingKey`,
  `sidecarCommandDefault` and `exportOp` may be left out. The chat stays, read
  only: `get_graph` and the session's graph context come from the CLI plan
  document, there is no edit backend, and the raw sidecar commands are not
  registered. Default `false`, which changes nothing.
- `SidecarProfileInput.openability.predicate`: the product's own answer to
  "can this file be shown as a diagram?", from the file's text and path. Given,
  it decides alone -- no sidecar probe, no decorator scan -- and it is the one
  form of openability a read-only profile may have.
- `meta.instanceName` on a node: the name it navigates as when that is not
  its label. A drill-down puts it on the crumb and the hierarchy outline
  matches its row against it (`wf:entityInstanceName`); the label and the
  entity name rename and lookups use stay as they were. For a producer whose
  node stands for a unit under another name: a clause drawn at the edge of the
  document that refers to it drills into the document that holds it, and the
  crumb should say that document, not the clause.
- The kind of an edge, for a sidecar whose `connect` can make more than one.
  A sidecar lists the kinds in its capabilities (`diagnostic.edgeRoles`,
  `[{ id, label, description? }]`); the create-edge handler then asks which
  (a role given on the operation, or the only one listed, is taken without
  asking) and sends it as `args.role`, and the delete handler sends the
  edge's `cal:edgeRole` as `args.role` so the right one of several edges
  between two nodes goes. The capabilities are asked once per sidecar command
  for the session, not on every connect. An agent's `create-edges` call is
  headless: it may name the kind in `args.role`, and is never asked; without
  one the sidecar's default kind is made. A sidecar that lists none is
  treated as before, on connect and on delete.
- `StorageRuntimeOptions.defaultLayout` (and `SidecarProfileInput.defaultLayout`):
  `'untangled'` or `'free-ports'` makes that layout the one a product's
  diagrams open with and the one Layout Diagram runs. Every loaded diagram
  carries the layout's graph options; a producer's own graph options still
  win. Untangled now says the declared port order explicitly, so it stays
  itself on a graph that defaults to Free Ports. Absent, nothing changes.
- Large graphs on the Java ELK server. A profile that ships the server's jar
  (`elkServer: { jar }`; Dialogram keeps one in
  `packages/diagram-server/resources/elk-server/`) lays out every graph past
  150 nodes or 400 edges there, and the rest on elkjs as before; anything the
  server cannot do falls back to elkjs. `<settingsNamespace>.layout.engine`
  (`auto`, `elkjs`, `elk-server`), `.layout.javaPath`, `.layout.javaOpts`
  (default `-Xmx2g`) and `.layout.serverTimeoutMs` are the person's. One JVM
  per extension host, started by the first layout that needs it and stopped
  with the extension. On NDF documents: Free Ports on 2000 clauses 8.2 s on
  elkjs, 2.6 s on the server. From mlir-viewer's elk-server engine, speaking
  only the server's gzip-framed mode (its plain mode hangs on a brace in an
  id) over one connection per layout. The jar carries ELK 0.8.1, elkjs 0.9.3.
- Links in the property panel lead somewhere. A click on an anchor in any
  text the panel renders (a node's body, a producer's facts) used to do
  nothing in the webview. `#<id>` now selects that element (by its id, or by
  the producer's own, kept on every node as `wf:graphNodeId`) and brings it
  into view, or opens the file reference in the link's title when the diagram
  does not draw it, `http(s):` and `mailto:` open in the browser, and anything else is a
  file reference the host resolves and opens: an absolute path or `file:` URI;
  a path relative to the node's own file or a folder above it; else the
  workspace's files ending with that path, the closest first (a quick pick
  when several match). `#L12`, `#L12-L20` and `:12-20` select lines;
  `::Name.member` and `#name` land on the symbol's definition.
- `meta.open: { file, line? }` on a node (`wf:open`): the file the node stands
  for, such as the code a specification clause names. A double-click opens it
  at its line, ahead of a drill-down, the node's views or its definition, and
  the panel's Basic Info links it.
- Producer-editable fields in any profile. An entry of `meta.parameters`
  marked `editable: true` gets an editor in a Fields section, committed
  through `updateNodeParameter` as typed: a select when the entry lists
  `choices`, an input with a list when it offers `suggestions`, a plain input
  otherwise. Until now the panel edited parameters only for a network runtime
  (`networkPropertySections`), as source expressions.
- `clientBehavior.propertySections: { ports?, annotations?, parameters?,
  entityType? }`: `false` hides the panel's port lists, its raw definition
  annotations, the definition's parameters, or Basic Info's Type row (task,
  workflow) with its change-type button: for a product whose pins mean
  nothing, whose facts already say it all, whose nodes have no parameters but
  their own fields, or whose node kinds are its own.
- `DiagramProfile.statusSource`: node states from a report the product's tool
  makes (which requirements are covered, which checks pass), shown on demand
  with the run overlay's drawing and no run driver. The profile gives a label,
  a show and a clear command, and `collect(file)` returning
  `ExecutionNodeState[]`; the platform registers the two commands (they take
  the diagram's URI, as an editor-title menu passes it, or act on the active
  diagram), offers "Show <label>" and "Clear <label>" on the canvas's context
  menu, and publishes what `collect` answers through the execution overlay a
  run driver gets as `DiagramRunHost.overlay`. A failure is reported and
  leaves the diagram as it was. `SidecarProfileInput.statusSource` is the same
  with `collect(file, cli)`, where `cli(args)` runs the configured CLI in the
  file's folder and resolves to its stdout parsed as JSON.
- Published node states are drawn. `overlay.publish(sourceUri, states)` held
  them and nothing sent them to the diagram; now each change goes to the
  webview as the whole set, and a node draws its state with the run overlay's
  classes (`running` the turning ring, `succeeded` green, `failed` red, `idle`
  nothing), matched by node id in whatever view is shown. They are re-applied
  to every model the server sends, and sent again when the editor reopens.
- `wf:graphNodeId` on every node: the id the producer's graph document gave
  it. The diagram names a node after its label, so this is how a state that
  names the producer's id finds its node; a state may name either.
- Richer hierarchy outlines. A producer can shape its outline rows
  (`HierarchyOutlineEntry`): `label` and `detail` (a title for an id, an id
  for a title), a node `family` (the row carries its colour), `badges`, and a
  `role`. A `group` row (a folder, a layer) only opens and closes and is
  transparent to paths: its children's paths are written as if it were not
  there. A `node` row stands for a node in the view above it, by the
  producer's `nodeId` (kept on every node as `wf:graphNodeId`): a click selects
  and centres it, opening that view first when another is shown, and a double
  click runs the canvas's own double-click on it. The filter matches labels
  and details too, and the current view's row opens with what is in it
  (with its own group rows). A labelled row drops the file chip; the panel is
  wider (up to 380 px, half the editor at most).
- `clientBehavior.outlineTitle`: what the hierarchy outline panel is called,
  its title and its button's tooltip ("Hierarchy" by default). The filter's
  placeholder now just says "Filter…".
- Read-only views: a producer marks one view read-only with
  `graph.meta.readOnly: true` (a projection of a file it reads but does not
  write, a project overview). The root carries `wf:readOnlyView`; the
  palette's tools are hidden while that view is shown (its header stays, and
  the tools come back on the next editable view), and the context menu
  leaves out Rename Entity, Duplicate, Edit Parameters and the boundary-port
  edits. Moving and laying out stay. Per view, so one editor passes between
  editable and read-only views in place; `supportsElementCreation: false`
  still empties the palette of a whole profile. A keyboard delete or label
  edit still reaches the producer's sidecar, which is expected to refuse it.
- `clientBehavior.edgeCaptions: 'once'`: of the edges that leave one port, or
  reach one port, with the same carried label, only the first in model order
  writes it; the router bundles them on one trunk, where their captions used
  to stack (twenty `depends-on` on one line). An edge whose caption is left
  out, or not written because captions are off, says what it carries in its
  hover tooltip. `true` (the default) and `false` are unchanged.
- `clientBehavior.edgeCaptions`: `false` draws an edge as its line alone, with
  no carried label, queue badge, last-token button or index label on it; the
  tooltip on hover still says what it carries. Default `true`, as before.
- `SidecarProfileInput.chat.sourceContext: 'reference'`: the chat session gets
  its source by reference instead of by content. No file is attached (the note
  names its path and size), the graph goes in as a line per node with its file
  and line, and a selected node as its name, what it is and where to read it,
  with a link to the file. The default, `embed`, is unchanged. A profile's own
  `chat.graphContextProvider` now wins over the edit capability's JSON export.
- Views of a unit besides its structure. A producer lists them on a node's
  `meta.views` (`[{ id, label }]`, and on `graph.meta.views` for the unit
  shown); the platform offers each as a context-menu item on the node and on
  the canvas, and a double-click on a node with no diagram behind it opens the
  first. A view shows in place as a crumb of the trail (`top / u_add ·
  Synthesis View`), is requested with `wf:view` (the `cli-plan` acquisition
  passes `--view <id>` to the plan command, the export op gets `view`), and
  keeps a layout of its own under `<unit>@<view>`. The view items sit last in
  the context menu, under a separator.

### Changed

- The context menu draws a separator above a group that follows the ungrouped
  items at the top, not only above a group that follows another group.
- `clientBehavior.doubleClickOpensSource`: a double-click on a node that is not
  a network instance opens the source it references in the text editor, at its
  definition. Off by default, so every existing diagram is unchanged. For a
  product whose leaves have a body no diagram shows yet: an HDL module or
  entity of processes and assignments. Network instances drill down as before.
- `newContainer.template` on the sidecar toolkit's profile input: the whole
  text of a new source file, from its name, for a product whose file is not a
  decorated Python function (a SystemVerilog module, a VHDL entity). Absent,
  the scaffold is the import line, the decorator and an empty function, as
  before.
- `SidecarProfileInput.sourceExtensions`: a sidecar-backed product whose source
  files have more than one extension (`.sv` and `.v`, `.vhd` and `.vhdl`) names
  them all. The platform's open/rename filters, the file watcher's default
  globs, the openability probe and the raw sidecar commands accept any of them;
  the new-file scaffold takes the first. `sourceExtension` stays honoured and is
  all a Python product needs.
- `DiagramStorageOptions.platformEntityItems` (and the same on the toolkit's
  profile input): `false` leaves the palette's Entities category to the
  product's own `entityPaletteItems`, for a product whose nodes are none of the
  platform's kinds. Default `true`, so every existing palette is unchanged.
- Sidecar toolkit, for a sidecar that is not Python: `openability.decoratorName`
  is optional (with only a probe, an undecidable probe opens the file instead of
  scanning for a decorator); `navigation: 'none'` installs no Python navigation
  provider and skips the Python caller scan; `chat.sourceMimeType` names what
  the agent receives the file as.
- A producer may place a port with its bundle instead of by its direction. A
  port's `side` (`west`/`east`) and a boundary node's `meta.side` say where it
  sits; `group` names the bundle. A handshake's `ready` then sits beside the
  `valid` and `data` it answers, and the wire between two nodes is a straight
  segment with the arrow pointing back instead of a loop around both. The
  direction is untouched: a `ready` output stays an output. The side reaches
  the shared port anchor (`cal:portSide`), ELK's port sides and row ordering,
  the label pass, the client hit areas and a mirrored boundary glyph
  (`cal:boundarySide`). Absent, everything is as before. An edge whose
  `meta.role` is `bidirectional` is drawn without an arrowhead.
- `documentErrorsToProblems` on the sidecar toolkit's profile input and runtime
  config: `true` publishes a loaded document's own root-level `errors` to the
  Problems panel with their file, line and column. Default `false`: a Python
  runtime's load errors stay in the diagram's overlay, as the diagnostics
  parity tests pin.
- A location in a graph document (`source`, `referencedSource`, `authoredSource`
  on a node, `source` on a port or an edge) may leave out its `file` when it is
  the graph's own, `graph.meta.file`; the reader puts it back before anything
  navigates. A hierarchy export of a large netlist repeated one absolute path on
  every element, a third of the export. A document with every file spelled out
  reads exactly as before.
- The server's ELK layout picks its option preset by the graph's size, so large
  graphs lay out in seconds instead of minutes. The default preset, with
  network-simplex placement and model order, took 41 s on a 344-node netlist
  module, 334 s on 1528 nodes and overflowed ELK's stack on 3293 nodes. Above
  150 nodes or 400 edges the middle preset applies (model order off,
  Brandes-Koepf placement, thoroughness 3: 1.7 s on 344 nodes, 9.3 s on 1528);
  above 1000 nodes or 3000 edges the fast preset (crossing minimisation off,
  simple placement, thoroughness 1, polyline routing, since orthogonal routing
  of a simply placed graph took 2289 s on 3293 nodes against 11.5 s: 3.8 s on
  1528 nodes, 11.5 s on 3293). The
  rule reads nothing but node and edge counts, applies to the initial layout on
  open and to every Layout command alike, and wins over Untangled's own
  placement in the fast tier, where the options it replaces are the ones that
  crash. A graph of up to 150 nodes and 400 edges gets exactly the options it
  did before. Each layout logs
  `[dialogram perf] layout <network>: tier=<default|middle|fast> nodes=<n> edges=<m>`,
  and a fast-tier layout says so in the diagram's status line.

### Fixed

- Export as SVG drew a running node's ring as a rainbow square over the
  node's title. In the editor the ring is HTML in a foreignObject, a turning
  gradient placed absolutely and masked down to a band, and the export copies
  neither the placement nor the mask for HTML. The export now draws the ring
  as a stroke of the same colours on the node's edge (without the glow),
  which standalone SVG renderers draw too; where the editor draws no ring (no
  band width, fewer than two colours) the export draws none. Colours are
  resolved to `rgb()` first, so `oklch()`, `color-mix()` or a stop with
  positions comes out right. The headless renderer's `--states` gets the same
  ring.
- A node state whose status is a name every object inherits (`toString`,
  `constructor`) passed the status check and put a function where a CSS
  class goes; the whole diagram then failed to draw. Only the four statuses
  pass now.
- A node family's colour now reaches every node in the family. The generated
  rules coloured external nodes and subgraphs only, so a product whose own
  nodes are plain saw its families only on nodes brought in from elsewhere,
  and every kind of its own in the task amber; a plain node in a family now
  takes the family's colour in its header, and its watermark icon too. The
  server put a plain node's family class on its header compartment only,
  where neither rule looks; it is now on the node as well, as it already was
  for external nodes and subgraphs.
- Reopening a saved layout put every node inside a container outside it: the
  layout file holds absolute positions and the loader wrote them back as
  positions relative to the parent, adding the container's offset twice. A
  reopened group also lost its size and the ports on its frame, which only the
  layout run produces; they are now rebuilt from the saved positions and
  routes.
- Moving a container saved only its own position: the layout file holds
  absolute positions, so its members reopened where they had been, out of
  the frame. A move now saves the new position of everything inside the
  moved node.
- The edge rerouter that runs after a move treated a group's frame as an
  obstacle, so an edge inside a group was routed around the group it is in.
- Clicking a node inside a group grew it. The group was declared resizable,
  so GLSP took the click for the start of a resize of the group, measured the
  group and its members in the hidden model and wrote the measured sizes
  back, larger than the nodes' own. Groups are no longer resizable by hand;
  measured bounds never resize a workflow node on the client
  (`NodeSizePreservingBoundsApplicator`, the `ComputedBoundsApplicator`); and
  a move never changes a node's size on the server unless its type is
  declared resizable, whatever size the client sends.
- A double-click opens one thing. On a node that is not a network instance,
  the network navigation listener opens its first view (or, with
  `doubleClickOpensSource`, its definition), and the viewer listener opened
  its definition as a preview as well: a specification clause opened its
  refinement trace and its heading at once. The viewer listener now stands
  back whenever the other opens something.
- Running a workflow no longer shows a "Model loading in progress" notification
  on every firing. The live overlay's signature changes with each firing and the
  editor reloads the model to redraw the glow; that refresh is now silent, as
  the run driver's own polling refreshes already were.
- ELK is told the side the producer placed a port on. It was told the side
  from the direction alone, so a bundle's `ready`, placed in the other margin,
  was routed to as if it sat on the far edge: the wire came around the outside
  of the margin and crossed the whole node, label included, to reach the glyph.
  It now arrives from the side the glyph faces, in one straight run.

### Tooling

- `scripts/render-svg/render.mjs`: a graph document in (what a producer's
  plan command prints), an SVG out, through the server's layout and the real
  client in headless Chrome, extracted as "Export as SVG" extracts it. Picks a
  layout (`--layout default|untangled|free-ports`, `--all-layouts` for all
  three side by side), extra ELK options (`--elk key=value`), the product's
  node families and stylesheets, client behavior flags and a theme, and node
  states to draw (`--states`, as a status source publishes them, through the
  client's own painter). For looking at what a change does to a real diagram
  without opening VS Code.
- `scripts/render-svg/render.mjs` left its work directory in the system's
  temporary folder after a failed layout or render, or an interrupt; it is
  now removed on every exit, or kept and named with `--keep`.

## [0.7.0] - 2026-09-01

Edge routing, and boundary ports as schematic symbols. (#6-#23)

The exported API surface is unchanged, but the minor bump is deliberate: it
marks a release that changes how diagrams are routed and drawn. Compatibility is
exact major.minor while pre-1.0, so **consumers must raise their expected
version to `0.7.0`** — `EXPECTED_DIALOGRAM_API_VERSION` in each shell's
`extension/main.ts` — or the platform will refuse to load for them.

### Added

- Orthogonal edge routing through libavoid, opt-in with
  `WORKFLOW_DIAGRAM_ROUTER=libavoid`. On the reference network it cuts crossings
  285 -> 239, node overlaps 43 -> 1 and bends 166 -> 94 against the built-in
  Manhattan router. The dependency is vendored as an eval-free build so the
  webview needs `wasm-unsafe-eval` rather than `unsafe-eval`. (#17)
- Edges route live in the webview while a node is dragged, using the same router
  and the same port anchors the server uses on commit — so the committed route
  replaces the live one without a visible jump. (#18)
- Feedback edges — the connections that close a loop — are drawn and highlighted
  as such. (#10)
- A chat tool for asking which editors can open a file. (#13)
- The property-panel chrome, field toolkit and CSS are exported for library
  consumers, parameterized by config rather than hard-coded ids. (#6)
- `docs/proposals/structured-port-types.md`: what the graph schema and operation
  vocabulary need before a boundary port's type can be edited, a product or
  variant type shown, or a type's definition navigated to. (#22)

### Changed

- Boundary ports draw as schematic port symbols instead of rounded pills: an
  arrow glyph on the wire's own axis, the name on that line, the type on a
  second line below. The wire used to meet the pill at its vertical centre,
  which is the gap between the two lines, so it ran through the middle of the
  label. Rows are a little over half the height of the old boxes. (#23)
- Nodes and boundary ports paint over edges rather than under them. The same
  order decides hit-testing, so a wire passing behind a node no longer takes a
  click meant for the node. (#23)
- Property sections that are empty — annotations, parameters, port lists — open
  collapsed; the header already carries the count. A boundary port no longer
  offers "Input Ports" and "Output Ports" at all, being itself a port. (#21)
- The compact layout releases boundary ports from their first/last columns, so
  ELK can place them beside whatever they connect to. (#19)
- A creation that touches two files is one undo step. (#14)

### Fixed

- Edges no longer render detached from their ports. Persisted edge routes are re-anchored to the
  current port anchors on load; the snap existed but had never run, because ports were resolved
  through a `GModelRoot.index` property that does not exist.
- Node sizes are server-authoritative on every path. A fresh open no longer commits the client's
  measured bounds — which include the port and type-footer overhang — nor re-anchors ports inside
  the committed width, so fresh-open and persisted-reopen geometry now agree.
- Diagrams no longer twitch on reload. ELK re-centres `FIXED_POS` ports on a whole-pixel routing
  lane, returning ports of odd height half a pixel low; its port geometry is no longer written
  into the model, and edge endpoints are snapped to the server anchors instead.
- A double-click no longer nudges the node it lands on. Any pointer movement while the button was
  down counted as a drag, so the tremor in a double-click committed a real move and rerouted the
  node's edges. Mouse only — keyboard nudges of any size still commit. (#19)
- Changing a boundary port's type no longer renames the port. Every label edit was routed to a
  rename of the nearest entity, which for a type label resolved to the port itself, so the port
  was renamed to whatever type was typed. (#22)
- Edges leave a port horizontally rather than on a diagonal, and several edges sharing one port
  fan out instead of turning at the same point. (#19, #23)
- A node's height accounts for its type label, so the label no longer overlaps what sits below. (#8)
- Feedback edges are styled on the element the class actually lands on, the walk starts where data
  enters the network, and the network is ordered the way a layout engine expects. (#11, #12)
- Every child process settles, so the loading notice always clears. (#15)
- The build type-checks what consumers actually compile. (#16)
- The file attached to a chat session is bound to that session. (#9)

### Security

- Resolved npm audit findings. (#7)

## [0.6.0] - 2026-07-29

MCP cutover: one agent surface. (#5, #6)

### Added

- `create-task-type` as a reversible GLSP operation and custom MCP tool (undoable).
- `create-edges` accepts `nodeName.portName` addressing.
- Auto-layout after agent structural edits.
- Shared, parameterized property-panel chrome, field toolkit and CSS for library consumers. (#6)

### Changed

- Agents now get exactly two servers: the in-host GLSP-MCP loopback (undoable diagram editing) and the in-process registry (read tools).
- Agent-dispatched node creation is headless (no dialog), with actionable errors and port-rich confirmations.
- Chat UX: named tool chips, scroll respected during streaming, clean new-session transcript, explicit empty-state picker, unique session names, model-loading notice always clears.

### Removed

- Legacy stdio MCP server and its plumbing.

### Fixed

- MCP label-edit renames now apply (were a silent no-op).

## [0.5.0] - 2026-07-28

GLSP-MCP adoption (parallel-run). (#4)

### Added

- Loopback HTTP GLSP-MCP server per opted-in diagram profile, advertised to agents alongside the legacy stdio server.
- Agent diagram edits ride GLSP operation handlers as reversible workspace edits — user-undoable like palette edits.
- Opt-in via `profile.mcp.enabled`; per-user rollback `dialogram.chat.useGlspMcp` (legacy `workflow.chat.useGlspMcp` honored).

### Changed

- Undo/redo persists the document so the diagram reloads immediately.

### Removed

- Server-stack `undo`/`redo` MCP tools (the host owns undo).

### Fixed

- Reversible-edit snapshots read authoritative disk content (no false undo refusals).
- Undo on an empty stack no longer shows an error toast.

## [GLSP 2.7.0 + Node 22] - 2026-07-28

Toolchain upgrade, no intended behavior change. (#3)

### Changed

- Exact GLSP 2.7.0 pins on a Node 22 toolchain.

### Fixed

- Diagram no longer force-reloads on build-artifact (`.py`) changes; own-source edits still reload.
- Enrichment/queue-visibility redeliveries take an agent-context-only fast path (less drag-time work).

## [0.4.0] - 2026-07-27

One chat panel everywhere. (#2)

### Changed

- Single diagram-profile chat panel across products, with richer chat configuration.

### Removed

- Chat-only API surface.

## [0.3.0] - 2026-07-24

Chat runtime convergence. (#1)

### Changed

- Unified the two chat runtimes into one ChatRuntime with shared selection context.
