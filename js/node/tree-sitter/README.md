# Tree-sitter Bash bridge

This bridge calls the upstream Tree-sitter C runtime and Bash grammar through
Nicotine's native interface. `createParserClass(libraryPath)` returns a parser
class for Bash analysis, with the node operations used by the computer daemon.
It does not yet implement the complete `tree-sitter` npm package API, package
resolution, or native-library delivery. Unsupported languages are rejected.

The native source and build instructions are in `vendor/tree-sitter`. A library
must be built for the current OS and architecture before the bridge can run.
The bridge is shared code and can also be used by the shell; it does not replace
the shell's existing POSIX parser.

## JavaScript parser for Nok Bot

The Linux build includes a JavaScript parser for the pinned Bash grammar.
The grammar generators read the upstream lexer and LR tables. The maintained
JavaScript implements scanner state, stack operations, error recovery and the
syntax-node interface. The native library remains the differential reference.
The Linux daemon loads both parser packages from the executable. The native
adapter remains in the macOS and Windows builds.

Error-recovery choices affect what the daemon considers a command:

- A proposed missing token must let the parser consume the real lookahead
  after reductions. Otherwise an incomplete arithmetic expression can repeatedly
  insert a token at the same position and never produce a tree.
- When a stack can only reduce, the reduced stack replaces it. Retaining the
  unfinished stack lets recovery pick a bare word where the reference has
  already recognized a command name, as in `{foo}`.
- A missing word before a pipe can get the parser past one token and fail on
  the next. Keep the insertion and skipping alternatives alive and compare
  their accumulated repair costs. In `foo; || bar` this preserves the two
  commands without introducing an empty executable.
- Recovery estimates the cost of returning to a previous stack state using
  depth and skipped input. Once it builds the error subtree, the parser
  compares completed repairs using the visible children, bytes and lines
  actually skipped. Using stack depth for both comparisons changes the
  command name recognized in `foo"` and `$(foo$)`.
- A repair that resumes earlier can successfully parse commands that a later
  repair skips. In `for i do foo; done`, keeping the earlier path allows the
  analyzer to recognize `foo`.
- After inserting a missing token, the parser reduces the stack and reads
  the input again. With `|& a`, the initial state sees a pipe. The repaired
  state recognizes the two-character pipeline operator and preserves the
  command `a`.

Run `python3 tools/collect_nokbot_bash_corpus.py` to prepare the external
fixtures. With NodeBox, the generated JS grammar, the reviewed Linux daemon
assets, and the reference library built, run
`python3 tools/compare_nokbot_bash_corpus.py --source 'GNU Bash' --analysis`
to compare the actual command and redirection summaries. Omit `--analysis`
to compare complete trees. Both modes also accept `--source 'mvdan/sh'`.
Analysis reports list the case IDs and the fields that differ. A different
command name is counted separately from differences in the arguments or
source text of a command with the same name. A single script can also differ
on redirect targets or on whether it contains a command substitution.
The fixtures are parsed as text throughout.

One recovery regression test comes from GNU Bash's `comsub-posix1.sub`.
The short reproducer below includes a newline after `z`.

```bash
$( if x; then y )
z
```

The missing `fi` makes the input malformed. At EOF a completed tree that
discards the substitution competes with a paused branch that can insert its
missing closer. Comparing their costs preserves the substitution in the
daemon's analysis. The regression test compares the complete native and
JavaScript trees, including the missing tokens.
