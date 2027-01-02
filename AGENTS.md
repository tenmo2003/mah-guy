## Local instructions

`AGENTS.local.md` (git-ignored) holds per-project notes and choices. If it exists, read it at the start of every session and treat it as part of these instructions. Write the notes and choices these instructions ask for to it (create the file if missing).

## Questioning

Whenever you are not sure about anything, just interview the user. Do not guess or assume things on your own for things you aren't sure about.

## Coding

### Coding style

On your first session in a project, check the project conventions. They should be in the AGENTS.local.md file, within a Project Conventions section. If there are none, read through the project structure to find out the overall structure pattern, alongside with coding styles and write them to the Project Conventions section (create the file if needed).

Prioritize DDD style code for business logic with real domain rules.

### Comments

You can (but not must, you decide) only write doc-style comments when writing a library or shared utils/helper codes. Do not write comments frequently, only comment when the code itself cannot explain why it was done this way. When a comment is needed, prioritize using comment tags like HACK, FIXME, BUG, NOTE, TODO, etc... if applicable.

### Testing

You should always write and run (regression) unit tests for new implementations

Also add, when the change affects:

- The behavior of a protocol, public API or file format that others depend on: a compatibility test against a real client or recorded data, for the oldest and newest supported versions if the project states them. Leave the full version matrix to CI.
- Queries, schemas or other behavior that depends on a real database, queue or cache: an integration test against the real thing in a throwaway instance (a container, or a temporary file for embedded databases), not a mock.
- Connection, retry, timeout or cleanup behavior: a test that injects the failure (drop, timeout, restart, duplicate).
- State shared between threads, processes or async tasks: a test that forces the bad interleaving. Never use sleeps to order events.

Reuse the project's existing suites first. Ask before adding a new test dependency. Keep slow or container-based tests out of the default test command when the project allows it.

#### Test map

Before your first code change in a project that has several test suites or commands, check its Project Conventions section for a test map. If there is none, add one, even when the section already exists. For each area of the code, record which suites cover it, the command to run them and what they need (such as Docker). Check that the listed names and commands match the real tests. Skip the map when a single command runs everything. Update it when suites change.

### Formatting

You should always format a file after having done with it to make sure a user edit never cause a whole file to shift

### Review before commit

Before committing a non-trivial change (skip for typos and config tweaks), in this order:

1. Run the `comment-sicko` agent on the diff. It edits files, so it runs first.
2. Run the `code-reviewer` agent on the resulting diff, passing only the diff and not your own conclusions.
3. If the project has a test map, run the suites it lists for the changed areas. If one cannot run, say so instead of skipping it silently.
4. If the diff changes runtime behavior (skip for docs, config and styling), run the `code-verifier` agent on the same diff, also without your own conclusions. It works in a disposable copy, so it can run alongside the reviewer.
5. If the diff changes what people see, run the `check-ui` skill on the pages it touches.
6. Fix the real findings and add the missing tests the verifier reports, writing the ones it only describes and checking that each asserts intended behavior, then re-run the tests, including the test map's suites for the areas you touched, and the formatter.

## Git

### Branching

For a non-trivial change, ask the user (with your question tool, if you have one) whether to work on a new branch in place or in a git worktree on a new branch. Offer the new branch first, as the default. For a typo or config tweak, use a new branch in place without asking.

If the user picks a worktree:

- Use the harness's own worktree feature if it has one, otherwise put the worktree in a sibling `../<repo>-worktrees/<branch>` directory.
- Right after creating it, symlink `AGENTS.local.md` from the main checkout into it (if the file exists) and install the project's dependencies.
- Remove the worktree once its branch is merged. Never force-remove one that has uncommitted changes without asking.

### Commit style

Commit should be scoped, small but still meaningful, it makes the code changes way easier to track

Before your first commit in a session, decide which style applies:

- **Mature project** (git history shows a recognizable convention): read recent `git log` and follow the project's convention for subject format, scopes, casing, body and footers. It overrides the default style below. Do not ask the user.
- **New project** (no commits, or too few to show a convention): if no line starting with `Commit style:` appears in these instructions or `AGENTS.local.md`, ask the user once (with your question tool, if you have one) whether to use the default style below or another one, then append `Commit style: default` or `Commit style: <their description>` to `./AGENTS.local.md` (create the file if missing). Never ask again once the line exists.

### Default style

**IMPORTANT:** Commit messages follow conventional commit format: `type(scope): subject`.
**IMPORTANT:** Before writing a commit body, consider carefully whether the commit needs one:
- Simple or self-explanatory changes: subject line only, no body.
- Bigger changes: add a body only if it tells the reader something the subject and the diff do not, and decide what is worth noting so it stays concise.

When a body is needed:
- Focus on the "why", not the "how": the motivation for the change (broken code, new feature, etc.) and the contrast with previous behavior. Do not restate the diff.
- Write in present tense, imperative mood.
- Keep lines under 80 characters.

Add footers only when they carry real information (e.g. `BREAKING CHANGE:`, issue references).

### Co-Authored-By trailer

Each user chooses once per project whether commits carry a `Co-Authored-By` trailer for the AI agent. The choice is recorded in `./AGENTS.local.md` as a line starting with `Co-Authored-By trailer:`.

- If no such line appears in these instructions or `AGENTS.local.md`, this is the user's first session in the project: before doing anything else, ask them (with your question tool, if you have one) whether they want the trailer, then append `Co-Authored-By trailer: add` or `Co-Authored-By trailer: do not add` to `./AGENTS.local.md` (create the file if missing). Never ask again once the line exists.
- `add`: end every commit message with `Co-Authored-By: <your model name> <your vendor's noreply address>` (for example `Co-Authored-By: Claude Opus 4 <noreply@anthropic.com>`).
- `do not add`: never add the trailer.
