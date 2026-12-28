#!/usr/bin/env bash
# Keeps this fork's `patched` merged with an upstream branch, without a person in the common case.
# Each run does one step and exits, so a timer can call it every few minutes:
#   1. merge the upstream into `sync/auto` and start fork-check.yml on it (once a day);
#   2. once that check passes, fast-forward `patched` to it;
#   3. on a real conflict or a failed check, start one agent thread and wait for `patched` to move.
# Runs on a host, not in Actions: GITHUB_TOKEN cannot push commits that change workflows.
#
#   fork-sync.sh <work-dir>     a clone or worktree used by nothing else; it is reset on every run
#
# Needs `gh` signed in with the workflow scope, git, node, pnpm and python3.
#   FORK_REPO     the fork (MusiCode1/t3code)
#   UPSTREAM_URL  what to merge (ttv20/t3code), branch UPSTREAM_BRANCH (patched)
#   REPORT        command that receives the agent's task on stdin; without it the task is printed
set -euo pipefail

work=${1:?usage: fork-sync.sh <work-dir>}
repo=${FORK_REPO:-MusiCode1/t3code}
upstream=${UPSTREAM_URL:-https://github.com/ttv20/t3code.git}
branch=${UPSTREAM_BRANCH:-patched}
fork_url=https://github.com/$repo.git
state=${XDG_STATE_HOME:-$HOME/.local/state}/fork-sync
mkdir -p "$state"
exec 9> "$state/lock"
flock -n 9 || exit 0
cd "$work"

GH_TOKEN=${GH_TOKEN:-$(gh auth token --user "${repo%%/*}")}
export GH_TOKEN
git() {
  command git -c core.hooksPath=/dev/null -c credential.helper= \
    -c credential.helper='!f() { echo username=x-access-token; echo "password=$GH_TOKEN"; }; f' "$@"
}

report() { # report <key> <text>: once per key
  if [ "$(cat "$state/reported" 2> /dev/null)" = "$1" ]; then return; fi
  if [ -n "${REPORT:-}" ]; then printf '%s\n' "$2" | bash -c "$REPORT"; else printf '%s\n' "$2"; fi
  echo "$1" > "$state/reported"
}

git fetch -q --no-tags "$fork_url" +patched:refs/fork-sync/patched
git fetch -q --no-tags "$upstream" "+$branch:refs/fork-sync/upstream"
patched=$(git rev-parse refs/fork-sync/patched)
incoming=$(git rev-parse refs/fork-sync/upstream)
candidate=""
if git fetch -q --no-tags "$fork_url" +sync/auto:refs/fork-sync/auto 2> /dev/null; then
  candidate=$(git rev-parse refs/fork-sync/auto)
fi

# A candidate counts only while it still contains everything in `patched`.
if [ -n "$candidate" ] && [ "$candidate" != "$patched" ] \
  && git merge-base --is-ancestor "$patched" "$candidate"; then
  run=$(gh run list --repo "$repo" --workflow fork-check.yml --event workflow_dispatch --limit 50 \
    --json displayTitle,status,conclusion,url \
    --jq "[.[] | select(.displayTitle | startswith(\"Check $candidate against\"))][0] // empty | [.status, .conclusion, .url] | join(\" \")")
  read -r status conclusion url <<< "${run:-none none none}"
  if [ "$status" = none ]; then
    base=$(git merge-base "$candidate" "$incoming")
    gh workflow run fork-check.yml --repo "$repo" --ref patched -f ref="$candidate" -f base="$base" -f full_tests=true
    echo "Started the check of $candidate"
  elif [ "$status" != completed ]; then
    echo "The check of $candidate is $status"
  elif [ "$conclusion" = success ]; then
    # Refused unless it is a fast-forward, so nothing pushed meanwhile is lost.
    git push -q "$fork_url" "$candidate:refs/heads/patched"
    echo "Moved patched to $candidate"
  else
    report "$candidate" "The automatic sync of $repo merged the upstream into sync/auto ($candidate), but its check ended with $conclusion: $url

Find what the merge broke, fix it on sync/auto and push. The next timer run checks the new commit and moves patched when the check passes. Do not push patched yourself."
  fi
  exit 0
fi

identify() {
  git config user.name > /dev/null || git config user.name "fork-sync"
  git config user.email > /dev/null || git config user.email "fork-sync@users.noreply.github.com"
}
clean() {
  git merge --abort 2> /dev/null || true
  git reset -q --hard
  git clean -qfd
}

# `patched` moved under an unfinished candidate: carry it over, so that conflicts resolved there
# are not resolved again. When that conflicts too, start over from `patched`.
if [ -n "$candidate" ] && ! git merge-base --is-ancestor "$candidate" "$patched"; then
  clean
  identify
  git checkout -q --detach "$candidate"
  if git merge -q --no-ff -m "chore: merge patched ($(git rev-parse --short "$patched")) into sync/auto" "$patched" > /dev/null 2>&1; then
    git push -q "$fork_url" HEAD:refs/heads/sync/auto
    echo "Merged patched into sync/auto ($(git rev-parse HEAD)); the next run starts its check"
    exit 0
  fi
fi

if git merge-base --is-ancestor "$incoming" "$patched"; then
  echo "patched already contains $incoming"
  exit 0
fi
# An agent is resolving an earlier merge; it ends by pushing sync/auto, or by patched moving.
if [ "$(cat "$state/reported" 2> /dev/null)" = "conflict $patched" ]; then
  echo "Waiting for the reported conflict on $patched"
  exit 0
fi
today=$(date +%F)
if [ "$(cat "$state/merged-on" 2> /dev/null)" = "$today $patched" ]; then exit 0; fi

clean
identify
git checkout -q --detach "$patched"
# From `patched`, not from the merge: the incoming side must not change what resolves it.
tool=$(mktemp)
trap 'rm -f "$tool"' EXIT
git show "$patched:scripts/fork-merge.py" > "$tool"

git merge -q --no-commit --no-ff "$incoming" > /dev/null 2>&1 || true
git rev-parse -q --verify MERGE_HEAD > /dev/null || { echo "The merge did not start" >&2; exit 1; }
if git ls-files -u -- pnpm-lock.yaml | grep -q .; then
  git checkout -q --theirs -- pnpm-lock.yaml
  lock=yes
fi
python3 -I "$tool" --modules
if [ "${lock:-}" = yes ] && ! git ls-files -u -- '*package.json' pnpm-workspace.yaml | grep -q .; then
  pnpm install --lockfile-only --ignore-scripts > /dev/null
  git add -- pnpm-lock.yaml
fi
left=$(git diff --name-only --diff-filter=U)
echo "$today $patched" > "$state/merged-on"
if [ -n "$left" ]; then
  git merge --abort
  report "conflict $patched" "The automatic sync of $repo cannot merge the upstream commit $incoming (branch $branch of $upstream) into patched ($patched). These files conflict in ways scripts/fork-merge.py does not resolve:

$(printf '%s\n' "$left" | sed 's/^/- /')

In a new worktree from patched: merge that commit with --no-commit, run python3 -I scripts/fork-merge.py --modules, and resolve the files above by hand, keeping both what the upstream changed and what the fork adds. Also look for changes Git merged without a conflict but wrongly: type check the packages you touched and run the tests next to the files. When a conflict comes from fork code inside an upstream file, move that code to its own module as part of the resolution. Commit the merge with a message that starts with \"chore: merge ttv20/t3code\" (scripts/fork-footprint.py looks for it) and push it to sync/auto (never to patched). The next timer run checks it on GitHub and moves patched when the check passes."
  exit 0
fi
git commit -q -m "chore: merge ${upstream##*github.com/} $branch ($(git rev-parse --short "$incoming"))"
git push -q --force-with-lease="sync/auto:$candidate" "$fork_url" HEAD:refs/heads/sync/auto
echo "Merged $incoming into sync/auto ($(git rev-parse HEAD)); the next run starts its check"
