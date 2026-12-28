#!/bin/sh
# All the tests of mstack on a Linux made for this, and the ones that only make sense there: the real bubblewrap and the
# real systemd of the user. It says what the computer lacks, runs all that it can, and ends in GOOD (0) or NOT GOOD (1).
#
#   sh test/linux/run.sh
#
# It needs a user that is not root, Node, git, and the network the first time, for `npm ci`. It installs nothing in the
# system. It makes one service of the user, `mstack@trial-of-mstack`, and takes it out. For a container: the Containerfile.
set -u
cd "$(dirname "$0")/../.." || exit 1

wrong=""
has() { printf '  has     %s\n' "$1"; }
lacks() {
  printf '  LACKS   %s\n          %s\n' "$1" "$2"
  wrong="$wrong
  - it lacks $1"
}
finish() {
  if [ -z "$wrong" ]; then
    printf '\nGOOD\n'
    exit 0
  fi
  printf '\nWhat is not good:%s\n\nNOT GOOD\n' "$wrong"
  exit 1
}
# The first number that a program says is at least this one: major, minor, patch
at_least() {
  printf '%s\n' "$1" | sed -n 's/^[^0-9]*\([0-9][0-9.]*\).*/\1/p' | head -n 1 |
    awk -F. -v a="$2" -v b="$3" -v c="$4" '{ found = 1; exit !($1 > a || ($1 == a && ($2 > b || ($2 == b && $3 >= c)))) } END { if (!found) exit 1 }'
}
there() { command -v "$1" >/dev/null 2>&1; }

# ---------------------------------------------------------------- without these nothing runs

echo "What this computer has"
if [ "$(uname -s)" != Linux ]; then
  lacks "a Linux" "This is $(uname -s). Here \`npm test\` runs all that does not need one"
  finish
fi
has "a Linux: $(uname -r)"

node_is="$(node --version 2>/dev/null)"
major="${node_is#v}"
major="${major%%.*}"
if { [ "$major" = 24 ] && at_least "$node_is" 24 22 3; } || at_least "$node_is" 26 13 1; then
  has "Node $node_is"
else
  lacks "Node ^24.22.3 or >=26.13.1" "It has ${node_is:-none}. Install it from https://nodejs.org"
fi
git_is="$(git --version 2>/dev/null)"
if at_least "$git_is" 2 38 0; then
  has "$git_is"
else
  lacks "git 2.38 or later" "It has ${git_is:-none}. Install the package \`git\` of the system"
fi
there npm || lacks "npm" "It comes with Node"
[ -z "$wrong" ] || finish

# ---------------------------------------------------------------- without these some of it says nothing

if [ "$(id -u)" = 0 ]; then
  lacks "a user that is not root" "root opens every folder, so the tests of what is closed say nothing. Call this as another user"
else
  has "a user that is not root: $(id -un)"
fi
case "$(pwd -P)/" in
  /tmp/* | /var/tmp/*) lacks "a folder that is not temporary" "Every role can write in $(pwd -P). Move the repository to the home, and call this there" ;;
esac
for program in bash python3 openssl tar; do
  there "$program" || lacks "$program" "Some tests call it. Install the package \`$program\` of the system"
done

if [ ! -d node_modules ]; then
  echo "  brings  the packages of package-lock.json, with \`npm ci\`"
  npm ci --no-audit --no-fund || {
    lacks "the packages of package-lock.json" "\`npm ci\` failed, and what it said is above"
    finish
  }
fi
if node_modules/.bin/esbuild --version >/dev/null 2>&1; then
  has "the packages of package-lock.json"
else
  lacks "packages that are of this system" "node_modules was made in another one. Delete it, and call this again"
  finish
fi

sandbox="$(node test/linux/programs/bubblewrap-lacks.ts 2>&1)" || sandbox="nobody could ask for bubblewrap
$sandbox"
if [ -z "$sandbox" ]; then
  has "bubblewrap, and it starts with what dsh asks"
else
  lacks "the sandbox of the roles" "$sandbox"
fi

systemd=no
case "$(systemctl is-system-running 2>/dev/null)" in
  "" | offline | unknown) lacks "systemd, as the first process" "Without it nothing keeps mstack alive. In a container, start it as the Containerfile says" ;;
  *)
    if [ -e "$HOME/.mstack" ]; then
      lacks "a home where mstack is not" "$HOME/.mstack is there, and the trial of systemd needs a user made for it"
    else
      has "systemd, and a user with nothing of mstack"
      systemd=yes
    fi
    ;;
esac

# ---------------------------------------------------------------- the tests

step() {
  name="$1"
  shift
  printf '\n%s\n' "$name"
  "$@" || wrong="$wrong
  - $name: it failed, and what it said is above"
}
step "The types" npm run check
step "The build" npm run build
step "All the tests, with the real bubblewrap" npm test
[ "$systemd" = no ] || step "The real systemd" env MSTACK_TRY_SYSTEMD=1 npx vitest run test/linux/systemd.test.ts
finish
