const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const { evaluate } = require("../agents/hooks/lib/guard-policy.cjs");

const HOME = "/home/u";
const shell = (command) => evaluate({ toolKind: "Shell", command }, { home: HOME });
const files = (toolKind, ...filePaths) =>
  evaluate({ toolKind, filePaths }, { home: HOME });

test("denies recursive force deletes", () => {
  assert.match(shell("rm -rf build"), /rm -rf/);
  assert.match(shell("rm -fr build"), /rm -rf/);
  assert.match(shell("rm -v -rf build"), /rm -rf/);
  assert.match(shell("npm ci && rm -rf dist"), /rm -rf/);
});

test("allows ordinary deletes", () => {
  assert.equal(shell("rm file.txt"), null);
  assert.equal(shell("echo rm -rf"), null);
});

test("denies force pushes in any position", () => {
  assert.match(shell("git push --force"), /Force push/);
  assert.match(shell("git push origin main -f"), /Force push/);
  assert.match(shell("git push --force-with-lease"), /Force push/);
  assert.match(shell("git fetch; git push -f origin"), /Force push/);
});

test("allows ordinary pushes", () => {
  assert.equal(shell("git push origin feat/x"), null);
  assert.equal(shell("git push -u origin fix-foo"), null);
});

test("denies reading or editing env files", () => {
  assert.match(files("Read", "/repo/.env"), /\.env/);
  assert.match(files("Edit", "/repo/sub/.env.production"), /\.env\.production/);
  assert.equal(files("Read", "/repo/env.js"), null);
  assert.equal(files("Read", "/repo/.envrc"), null);
});

test("denies private home directories, with or without tilde", () => {
  assert.match(files("Read", "/home/u/.ssh/id_rsa"), /~\/\.ssh/);
  assert.match(files("Read", "~/.aws/credentials"), /~\/\.aws/);
  assert.equal(files("Read", "/home/u/.sshconfig"), null);
  assert.equal(files("Read", "/home/u/.ssh"), null);
});

test("checks every path of a multi-file edit", () => {
  assert.match(files("Edit", "/repo/a.js", "/repo/.env"), /\.env/);
});

test("ignores tools it has no rules for", () => {
  assert.equal(evaluate({ toolKind: "Other", command: "rm -rf /" }), null);
  assert.equal(evaluate({ toolKind: "Question" }), null);
});

const DELETE = /rm -rf/;
const PUSH = /Force push/;

function denies(reason, commands) {
  for (const command of commands) assert.match(shell(command) ?? "allowed", reason, command);
}

function allows(commands) {
  for (const command of commands) assert.equal(shell(command), null, command);
}

test("denies recursive force deletes however the flags are spelled", () => {
  denies(DELETE, [
    "rm -rfv x",
    "rm -Rf x",
    "rm -r -f x",
    "rm --recursive --force x",
    "rm --rec --fo x",
    "rm x -rf",
  ]);
  denies(DELETE, ["rm -rv x", "rm -r -- -f", "rm -r --one-file-system x"]);
  allows(["rm -f x", "rm -- -rf"]);
});

test("denies force pushes however they are spelled", () => {
  denies(PUSH, [
    "git push -fu origin x",
    "git push -uf origin x",
    "git push origin main \\\n  --force",
    "git push origin +main",
    "git -C repo push --force",
    "git -c a.b=c --no-pager push -f",
  ]);
  allows([
    "git push -ofoo origin x",
    "git push origin fix-f",
    "git push origin a+b",
    "git stash push -f",
    "git -C push fetch -f",
  ]);
});

test("finds commands after every separator", () => {
  for (const separator of ["\n", "\r\n", ";", " & ", "&&", "||", "|", "|&"]) {
    denies(DELETE, [`ls${separator}rm -rf x`]);
    denies(PUSH, [`git status${separator}git push --force`]);
  }
  denies(DELETE, [
    "(rm -rf x)",
    "if true; then rm -rf x; fi",
    "for a in b; do rm -rf $a; done",
    "f() { rm -rf x; }",
  ]);
});

test("does not match text inside quotes, comments or heredocs", () => {
  allows([
    "echo 'a; rm -rf b'",
    "git commit -m 'x && git push --force'",
    'echo "a\nrm -rf b"',
    'echo "say \\"hi\\"; rm -rf b"',
    "echo $'it\\'s; rm -rf b'",
    "echo a\\;rm -rf b",
    "ls # ; rm -rf x",
    "cat <<'EOF' > notes.md\nrm -rf x\nEOF",
    "cat <<-EOF\n\trm -rf x\n\tEOF\nls",
    "echo '$(rm -rf x)'",
  ]);
});

test("keeps looking after quotes, comments, heredocs and arithmetic end", () => {
  denies(DELETE, [
    "echo 'a'; rm -rf x",
    'echo "a"; rm -rf x',
    "echo $'it\\'s'; rm -rf x",
    "# don't\nrm -rf x",
    "echo a#b; rm -rf x",
    "cat <<EOF\ntext\nEOF\nrm -rf x",
    "cat <<A <<B\n1\nA\n2\nB\nrm -rf x",
    "cat <<EOF\nrm -rf x",
    "cat <<<EOF\nrm -rf x\nEOF",
    "echo $((1<<2))\nrm -rf x\n2",
    "((a = 1<<2))\nrm -rf x\n2",
    "'rm' \"-rf\" x",
    "r\\m -rf x",
  ]);
});

test("ignores redirects around a command", () => {
  denies(DELETE, [
    "rm x 2>&1 -rf",
    "rm x &>log -rf",
    "> log rm -rf x",
    "2>/dev/null rm -rf x",
    "rm -rf>log x",
  ]);
  allows(["rm x > -rf"]);
});

test("looks inside command substitutions", () => {
  denies(DELETE, [
    "echo $(rm -rf x)",
    'echo "$(rm -rf x)"',
    "echo `rm -rf x`",
    'echo "`rm -rf x`"',
    "cat <(rm -rf x)",
    'echo "$(echo ")")"; rm -rf x',
    "rm $(echo x) -rf",
    "rm `echo x` -rf",
  ]);
});

test("looks through wrappers, assignments and program paths", () => {
  denies(DELETE, [
    "sudo rm -rf x",
    "sudo -u root rm -rf x",
    "FOO=1 rm -rf x",
    "env -u A B=1 rm -rf x",
    "/bin/rm -rf x",
    "ls | xargs -0 -n 1 rm -rf",
    "timeout -k 5 10 rm -rf x",
    "nice -n 5 rm -rf x",
    "time nohup rm -rf x",
  ]);
  allows(["sudo echo rm -rf x", "sudo", "FOO=1", "constructor -rf x"]);
});

test("looks inside scripts handed to another shell", () => {
  denies(DELETE, [
    "bash -c 'cd a && rm -rf b'",
    "bash -lc rm -rf x",
    "bash -o pipefail -c 'rm -rf x'",
    "sudo sh -c 'rm -rf x'",
    "eval 'rm -rf x'",
    "bash <<EOF\nrm -rf x\nEOF",
  ]);
  allows(["bash -c 'echo hi'", "bash script.sh", "bash -c"]);
});

test("tracks parens and case patterns inside a substitution", () => {
  denies(DELETE, [
    'echo "$( (cd a); rm -rf x )"',
    'x="$(diff <(a) <(b); rm -rf x)"',
    'echo "$(case a in a) echo;; esac; rm -rf x)"',
    "echo $(case a in a) rm -rf x;; esac)",
    'echo "$(if a; then case a in (a) b;; esac; fi; rm -rf x)"',
    "case a in a) rm -rf x;; esac",
    "rm <(ls) -rf x",
  ]);
  allows(['echo "$(echo case) rm -rf x"', 'echo "$(case a in a) b;; esac) ; rm -rf x"']);
});

test("looks inside arithmetic and nested subshells", () => {
  denies(DELETE, [
    "echo $(( $(cd a; rm -rf x) + 1 ))",
    'echo "$((1+$(rm -rf x)))"',
    "((cd a; rm -rf x); (cd b))",
    "(( $(rm -rf x) ))",
  ]);
});

test("reads parameter expansions as part of a word", () => {
  denies(DELETE, [
    "echo ${a/ #/-}; rm -rf x",
    "echo ${a:- # }; rm -rf x",
    'echo "${a:-"}"}"; rm -rf x',
    "echo ${a:-'}'}; rm -rf x",
    "echo ${a:-\\}}; rm -rf x",
    "echo ${a:-$(rm -rf x)}",
  ]);
});

test("runs substitutions in a heredoc only when its delimiter is unquoted", () => {
  denies(DELETE, ["cat <<EOF\n$(rm -rf x)\nEOF", "cat <<EOF\nit's `rm -rf x`\nEOF"]);
  allows([
    "cat <<'EOF'\n$(rm -rf x)\nEOF",
    'cat <<"EOF"\n$(rm -rf x)\nEOF',
    "cat <<\\EOF\n$(rm -rf x)\nEOF",
    "cat <<EOF\n\\$(rm -rf x)\nEOF",
    "git commit -m \"$(cat <<'EOF'\nfix: don't\nrm -rf x\nEOF\n)\"",
    "cat <<'EOF'\r\nrm -rf x\r\nEOF\r\n",
    "cat <<EOF\n\tEOF\nrm -rf x\nEOF",
  ]);
});

test("decodes ANSI-C and locale quotes", () => {
  denies(DELETE, ["bash -c $'cd a\\nrm -rf x'", "rm\\\n -rf x", 'echo "$\'"; rm -rf x', '$"rm" -rf x']);
});

test("checks quoted scripts unless the program treats them as text", () => {
  denies(DELETE, [
    'ssh host "cd a && rm -rf x"',
    "ssh host rm -rf x",
    'docker exec c sh -c "cd a && rm -rf x"',
    "su -c 'cd a; rm -rf x'",
    "find . -exec rm -rf {} +",
    "find . -exec sh -c 'cd a; rm -rf x' \\;",
    "trap 'rm -rf x' EXIT",
    "env -S 'rm -rf x'",
    "git submodule foreach 'cd a; rm -rf x'",
    "bash -c -- 'rm -rf x'",
    "bash -ce 'rm -rf x'",
    "setsid rm -rf x",
    "function f { rm -rf x; }",
    "a+=1 rm -rf x",
    "! rm -rf x",
    "$() rm -rf x",
  ]);
  denies(PUSH, ["git --config-env a=b push -f", "git --git-dir x push -f", "git --work-tree x push -f", "git --attr-source x push -f", "git push -4f"]);
  allows([
    "grep 'a; rm -rf b' notes.md",
    "sudo grep 'a; rm -rf b' notes.md",
    'gh pr create --body "a\nrm -rf b"',
    "git -C a log --grep 'a; rm -rf b'",
    "git rm -rf x",
    "git commit -F - <<EOF\nrm -rf x\nEOF",
    "a=(rm -rf x)",
    "git push origin +",
    "rm - x",
  ]);
});

test("checks text piped or redirected into a shell", () => {
  denies(DELETE, [
    "echo 'cd a; rm -rf x' | bash",
    "echo rm -rf x | sudo bash",
    "cat <<EOF | bash\nrm -rf x\nEOF",
    "echo 'rm -rf x' | tee log | sh",
    "echo 'rm -rf x' |\n sh",
    "echo 'rm -rf x' |& sh",
    "echo 'rm -rf x' | ssh host",
    "ssh host <<EOF\nrm -rf x\nEOF",
    "bash <<< 'rm -rf x'",
  ]);
  allows(["echo 'rm -rf x' | cat", "cat <<< 'rm -rf x'"]);
});

test("checks all text when the script also starts a shell", () => {
  denies(DELETE, [
    "bash -c \"$(cat <<'EOF'\ncd a\nrm -rf x\nEOF\n)\"",
    "eval \"$(echo 'cd a; rm -rf x')\"",
    "ssh host \"$(cat <<'EOF'\nrm -rf x\nEOF\n)\"",
    "echo 'cd a; rm -rf x' > s.sh && bash s.sh",
    "cat > s.sh <<'EOF'\nrm -rf x\nEOF\nbash s.sh",
    "(echo 'rm -rf x') | bash",
    "{ echo 'rm -rf x'; } | bash",
    "bash <(echo 'rm -rf x')",
    "bash < <(echo 'rm -rf x')",
    "source <(echo 'rm -rf x')",
    "echo 'rm -rf x' | (cd b; bash)",
    "if true; then echo 'rm -rf x' | bash; fi",
    "printf 'cd .\\nrm -rf x\\n' | bash",
    "echo -e 'rm -rf x' | bash",
    "echo -e rm -rf x | bash",
    "echo 'sudo rm -rf x' | fish",
    "cat <<'EOF' | bash\nssh h \"cd a; rm -rf x\"\nEOF",
    "cat <<'EOF' | bash\necho 'rm -rf x' | bash\nEOF",
    "a=('rm -rf x'); eval \"${a[0]}\"",
  ]);
  allows(["bash test.sh 'rm -rf case'", "bash build.sh && git commit -m 'stop using rm -rf x'"]);
});

test("allows text that cannot reach the shell in the same script", () => {
  allows([
    "echo 'rm -rf x'; bash build.sh",
    "echo 'rm -rf x' && bash -x ./scripts/build.sh --fast",
    "echo 'rm -rf x'; bash -euo pipefail build.sh; bash build.sh",
    "chmod +x build.sh && echo 'rm -rf x' && bash build.sh",
    "chmod 755 build.sh; echo 'rm -rf x'; bash build.sh",
    "echo 'rm -rf x'; bash $HOME/build.sh",
    "source .venv/bin/activate && echo 'rm -rf x'",
    "echo 'rm -rf x'; bash -c 'npm test'",
    "echo 'rm -rf x'; bash -c 'echo $HOME'",
    "echo 'rm -rf x'; bash -c '$SHELL_COMMAND'",
    "echo 'rm -rf x'; ssh -p 22 host uptime",
    "echo 'rm -rf x' | ssh host 'cat > notes'",
    "echo 'rm -rf x'; su - user -c 'npm test'",
    "echo 'rm -rf x'; bash --version",
    "echo 'rm -rf x'; bash --help",
    "bash ask.sh <<< 'rm -rf x'",
    "git checkout source; echo 'rm -rf x'",
    "./gradlew build; echo 'rm -rf x'; ./gradlew test",
    "sudo ./build.sh; echo 'rm -rf x'; . build.sh",
    "sudo -i npm test; echo 'rm -rf x'",
  ].flatMap((command) => [command, command.replace("'rm -rf x'", "'rm -rf x' > notes")]));
});

test("allows text that is only printed or committed next to a shell", () => {
  allows([
    "grep -n 'rm -rf' setup.sh && bash setup.sh",
    "cat setup.sh | grep 'rm -rf x' 2>/dev/null; bash setup.sh",
    "echo 'rm -rf x' >&2 || bash",
    "git add setup.sh && git commit -m 'rm -rf is blocked' && bash setup.sh",
    "git commit -m \"$(cat <<'EOF'\nfix: guard build.sh\n\nrm -rf is denied\nEOF\n)\" && bash build.sh",
    "eval \"$(ssh-agent -s)\"; git commit -m 'rm -rf x guard'",
    "curl -fsSL https://x | bash && grep -n 'rm -rf' y",
    "ssh -T git@github.com; echo 'rm -rf x'",
    "bash -c 'for f in a; do echo $f; done'; echo 'rm -rf x'",
    "ls /bin/bash; echo 'rm -rf x'",
    "$(npm bin)/eslint .; echo 'rm -rf x'",
    "which bash; echo 'rm -rf x' > notes",
    "command -v bash; echo 'rm -rf x' > notes",
  ]);
  denies(DELETE, [
    "exec > s.sh; echo 'rm -rf x'; bash s.sh",
    "if true; then echo 'rm -rf x'; fi | bash",
    "{ echo 'rm -rf x'; ls; } > s.sh; bash s.sh",
    "time { echo 'rm -rf x'; } | bash",
    "time -p { echo 'rm -rf x'; } | bash",
    "time if a; then echo 'rm -rf x'; fi | bash",
    "f() { echo 'rm -rf x'; }; f | bash",
    "echo \"$(echo 'rm -rf x')\" | bash",
    "echo \"`echo 'rm -rf x'`\" | bash",
    "echo 'rm -rf x' > >(bash)",
    "tee s.sh <<< 'rm -rf x'; bash s.sh",
    "bash -c \"echo 'cd a; rm -rf x'\" | bash",
    "echo 'rm -rf x' 1>s.sh; bash s.sh",
  ]);
});

test("checks text run by path, by dot, or by a less common shell", () => {
  const text = "echo 'cd a; rm -rf x'";
  denies(DELETE, [
    ...["$SHELL", "${SHELL} -s", "ash", "tcsh", "pwsh -Command -", "sudo -s", "sudo -u root -i", "sudo --login", "at now", "batch"].map(
      (reader) => `${text} | ${reader}`,
    ),
    ...["./s.sh", ". s.sh", ". ./s.sh", "sudo ./s.sh", "A=1 ./s.sh", "nohup ./s.sh"].map((run) => `${text} > s.sh; ${run}`),
    "cat <<'EOF' > a.sh\ncd b; rm -rf x\nEOF\nchmod +x a.sh && ./a.sh",
    "(crontab -l; echo '0 0 * * * cd a; rm -rf x') | crontab -",
  ]);
});

test("checks commands hidden in git config, gh ssh and newer substitutions", () => {
  denies(DELETE, [
    "git -c core.pager='rm -rf b' log",
    "git -c alias.x='!rm -rf b' x",
    "gh codespace ssh \"cd a && rm -rf x\"",
    "echo ${ cd a; rm -rf x; }",
    "echo ${| rm -rf x; }",
    "echo \"`echo \\\"it's\\\"; rm -rf x`\"",
    "echo \"`echo \\\"it's\\\"; nice rm -rf x`\"",
    "cat <<EOF | bash\n$(echo 'rm -rf x')\nEOF",
    "mytool 'bash -c \"cd a; rm -rf x\"'",
    "echo `echo \"`; echo 'rm -rf x'",
    "cat <<'EOF' | bash\ndocker exec c mysh 'cd a\nrm -rf x'\nEOF",
  ]);
  allows(["git -c user.name='A B' commit -m 'a; rm -rf b'"]);
});

test("does not mistake prose, values or subcommands for a program", () => {
  allows([
    'glab mr create --description "Fix\nrm -rf x is blocked"',
    'curl -d "a\nrm -rf x" url',
    "bd create --body 'Run:\nbash x.sh\nrm -rf y'",
    "man rm -rf",
    "git push --push-option +x",
    "git push -o +x origin y",
    "files=(\n  rm -rf\n)",
    "docker rm -f -r x",
    "docker compose rm -rf",
    "aws s3 rm s3://b/x --recursive",
    "gsutil -m rm -r gs://b/x",
    "gcloud storage rm -r gs://b/x",
    "svn rm -r x",
    "npm rm -r --force x",
  ]);
  denies(DELETE, ["gcloud compute ssh vm -- rm -rf x", "docker exec c rm -rf x", "docker run i rm -rf x", 'mytool "Fix\ncd a; rm -rf x"']);
});

test("checks text that can reach a shell indirectly", () => {
  denies(DELETE, [
    "echo 'rm -rf x' | xargs -0 bash -c",
    "echo 'rm -rf x' | xargs -I{} bash -c '{}'",
    "echo 'rm -rf x' | bash -s",
    "echo 'rm -rf x' | bash -s arg",
    "echo 'rm -rf x' | bash -o pipefail",
    "echo 'rm -rf x' | bash -",
    "echo 'rm -rf x' | bash /dev/stdin",
    "echo 'rm -rf x' | bash -c bash",
    "echo 'rm -rf x' | bash -c '$(cat)'",
    "echo 'rm -rf x' | bash -c \"$(cat)\"",
    "echo 'rm -rf x' | env -S 'bash -s'",
    "echo 'rm -rf x' | ssh -p 22 host",
    "echo 'rm -rf x' | ssh host 'bash -s'",
    "echo 'rm -rf x' | su user",
    "echo 'rm -rf x' | parallel",
    "echo 'rm -rf x' > a/s.sh; bash b/s.sh",
    "echo 'rm -rf x' > s\\.sh; bash s.sh",
    "echo 'rm -rf x' > s.sh; bash -c 'bash s.sh'",
    "echo 'rm -rf x' > t; mv t s.sh; source s.sh",
    "echo 'rm -rf x' > s.sh; bash *.sh",
    "f=s.sh; echo 'rm -rf x' > $f; bash $f",
    "echo 'rm -rf x' > s.sh; bash $(ls s.sh)",
    "echo 'rm -rf x' > s.sh; bash ${d}s.sh",
    "echo 'rm -rf x' > s.sh; bash ./$(ls)",
    "echo 'rm -rf x' > s.sh; bash ./`ls`",
    "echo 'rm -rf x' | bash -c \"cd a; $(cat)\"",
    "echo 'rm -rf x' | xargs -0 bash -c 'eval \"$0\"'",
    "echo 'rm -rf x' | bash --rcfile b",
    "parallel nice rm -rf ::: x",
    "V='rm -rf x' bash -c '$V'",
    "V='rm -rf x'; bash -c \"cd a; $V\"",
  ]);
});

test("checks all text of a script with unbalanced quotes or parens", () => {
  denies(DELETE, [
    "cat > s <<'EOF'\nbash -c \"$(cat <<'EOF'\ncd a; rm -rf x\nEOF\n)\"\nEOF\nbash s",
    "echo 'rm -rf x'; echo \"",
    "echo 'rm -rf x'; echo '",
    "echo 'rm -rf x'; )",
  ]);
  allows(["(echo 'rm -rf x')", "case a in a) echo 'rm -rf x';; esac"]);
});

test("allows ordinary commands that only mention a denied one", () => {
  allows([
    'npm test -- -t "denies rm -rf"',
    "sed -i 's/rm -rf/trash/' f",
    "sed -n '/rm -rf/p' f",
    "awk '/rm -rf/ { print }' f",
    'git diff -G "rm -rf"',
    "python3 - <<'EOF'\ns = s.replace(\"rm -rf x\", \"trash x\")\nEOF",
    "python3 -c \"print('never run rm -rf x')\"",
    'MSG="stop using rm -rf x"; git commit -m "$MSG"',
    'claude -p "explain rm -rf /"',
    '[ "$c" = "rm -rf" ]',
    "printf 'a; rm -rf b'",
    "git tag -m 'a; rm -rf b' v1",
    "sudo git rm -rf x",
    "find . -exec git rm -rf x \\;",
    "egrep 'a; rm -rf b' f",
    "fgrep 'a; rm -rf b' f",
    "rg 'a; rm -rf b'",
    "jq '.a; rm -rf b' f",
    "git merge -m 'a; rm -rf b' x",
    "git notes add -m 'a; rm -rf b'",
    "git stash push -m 'a; rm -rf b'",
  ]);
  denies(DELETE, ["watch 'cd a; rm -rf x'", "watch 'bash -c \"rm -rf x\"'", "watch 'ssh h \"rm -rf x\"'"]);
});

test("looks past names that are values or paths, not programs", () => {
  denies(DELETE, [
    "sudo -u git rm -rf x",
    "find ./git -exec rm -rf {} +",
    "find . -name git -exec rm -rf {} +",
    "find . -name cat -exec sh -c 'cd a; rm -rf x' \\;",
    "GIT_DIR=/srv/git rm -rf x",
    "env -C /srv/git rm -rf x",
    "PAGER=/bin/cat bash -c 'cd a; rm -rf x'",
  ]);
  denies(PUSH, ["sudo -u git git push --force"]);
});

test("balances quotes and parens the way bash does", () => {
  denies(DELETE, [
    "echo \"${b//'\"'/}\"; rm -rf x",
    "echo \"${a#'\"'}\"; rm -rf x",
    'echo "${a:-\'}"; rm -rf x',
    'echo "$(echo $(( ((1+2)) * 3 )); rm -rf x)"',
    "rm $(((2))) -rf",
    'echo "$( (a $(b) ); rm -rf x)"',
    'echo "$(if a; then b; else case a in a) b;; esac; fi; rm -rf x)"',
    'echo "$(case a in a) echo $(b);; c) d;; esac; rm -rf x)"',
    'echo "\\\\"; rm -rf x',
    ">$(echo a) rm -rf x",
    'echo "$( (esac); rm -rf x)"',
    'echo ""#b; rm -rf x',
    "rm x >|f -rf",
    "rm >(cat) -rf x",
    "cat <<A <<B\nrm -rf x\nB\n",
    "echo a\u00a0# ; rm -rf x",
  ]);
  allows(['echo "$( (a) ) ; rm -rf x"', "a+=(rm -rf x)", "cat <<-A\n  A\nrm -rf x\n\tA"]);
});

test("does not treat backslashes in PowerShell paths as escapes", () => {
  const powershell = (command) => evaluate({ toolKind: "Shell", toolName: "powershell", command });
  assert.match(powershell("cd C:\\a\\;rm -rf x") ?? "allowed", DELETE);
  assert.match(powershell('git commit -m "say `"hi`" x"; git push --force') ?? "allowed", PUSH);
});

test("skips PowerShell block comments but not what follows them", () => {
  const powershell = (command) =>
    evaluate({ toolKind: "Shell", toolName: "powershell", command }) ?? "allowed";
  for (const command of [
    "echo a <# c #>; rm -rf x",
    "<# don't #>; rm -rf x; echo 'a'",
    "echo '<#'; rm -rf x; echo '#>'",
    'echo "<#"; rm -rf x; echo "#>"',
    "# <#\nrm -rf x\n# #>",
    "@'\nit's <#\n'@ | Out-File a; rm -rf x; echo '#>'",
  ]) assert.match(powershell(command), DELETE, command);
  assert.equal(powershell("<# rm -rf x #> ls"), "allowed");
});

function nestedHeredocs(depth) {
  let script = "ls";
  for (let level = 0; level < depth; level++) script = `bash <<E${level}\n$(${script}\n)\nE${level}`;
  return script;
}

test("denies scripts too complex to check", () => {
  const depth = 20000;
  denies(/too complex/, [
    `echo ${"$(".repeat(depth)}${")".repeat(depth)}`,
    `${"eval ".repeat(depth)}ls`,
    nestedHeredocs(24),
    "-a rm ".repeat(20000),
  ]);
  allows([`${"eval ".repeat(8)}ls`, nestedHeredocs(3)]);
  denies(DELETE, [`echo \`${"a;".repeat(200000)}rm -rf x\``]);
});

test("scans long repetitive input quickly", () => {
  const started = performance.now();
  allows(["cat <<A\n".repeat(20000), "((".repeat(50000), "! ".repeat(50000)]);
  assert.ok(performance.now() - started < 2000);
});

test("survives malformed input", () => {
  allows(["", "'", '"', "`", "`\\", "$(", "$((", "$'", "$'\\", "\\", "<", "<<", "&", ")", "a <<EOF"]);
  assert.equal(evaluate({ toolKind: "Shell" }), null);
  assert.equal(evaluate({ toolKind: "Read" }), null);
});

test("matches private directories by path segment", () => {
  assert.match(files("Read", "/home/u/.ssh/..key"), /~\/\.ssh/);
  assert.equal(files("Read", "/home/u/.ssh/../notes"), null);
  assert.equal(files("Read", "/home/u"), null);
  assert.equal(files("Read", "/repo/prod.env"), null);
});

test("uses the current user's home by default", () => {
  const key = `${os.homedir()}/.ssh/key`;
  assert.match(evaluate({ toolKind: "Read", filePaths: [key] }), /~\/\.ssh/);
});

test("keeps the recursive force rule for PowerShell", () => {
  const powershell = (command) => evaluate({ toolKind: "Shell", toolName: "powershell", command });
  assert.equal(powershell("rm -r x"), null);
  assert.match(powershell("rm -r -f x") ?? "allowed", DELETE);
});
