#!/usr/bin/env bash
# Measures the script tests so that a test deletion can be proved safe.
#
# Usage: bash scripts/measure-test-pruning.sh OUTPUT_DIR
#
# Run the script on the base commit and on the changed commit, then compare
# the two outputs:
#   summary.txt            test counts, wall times and their median, and line
#                          coverage of the scripts under test
#   python-arcs.txt        each covered line and branch arc of scripts/indexnow.py
#   python-mutants.txt     each mutant of scripts/indexnow.py: killed or survived
#   ts-lines.txt           each covered line of the TypeScript scripts under test
#   ts-mutants.txt         each Stryker mutant of scripts/check-site-audit.ts (HTML budget)
#   copy-slop-mutants.txt  each Stryker mutant of scripts/check-copy-slop.ts
#   table-breaks-mutants.txt each Stryker mutant of table-code-breaks.js
#   css-mutants.txt        each style.css font mutant and the font swap cases that
#                          fail on it
# A deletion is safe when the arcs, lines, and killed mutants are the same.
#
# Environment: RUNS (timed runs, default 3), MAX_LOAD (a timed run waits until
# the 1-minute load average is under it, default 16).
set -Eeuo pipefail

if (($# != 1)); then
  printf 'usage: %s OUTPUT_DIR\n' "$0" >&2
  exit 2
fi
out="$(mkdir -p "$1" && cd "$1" && pwd)"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
runs="${RUNS:-3}"
max_load="${MAX_LOAD:-16}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$root"

# copy DIR: a copy of the tracked files, with this checkout's packages.
copy() {
  mkdir -p "$1"
  git ls-files -z | xargs -0 tar -cf - | tar -xf - -C "$1"
  ln -s "$root/node_modules" "$1/node_modules"
}

load() { sysctl -n vm.loadavg 2>/dev/null | awk '{print $2}' || awk '{print $1}' /proc/loadavg; }
now() { python3 -c 'import time; print(time.monotonic())'; }

# Test counts and wall times.
times=()
for ((run = 1; run <= runs; run++)); do
  while awk -v load="$(load)" -v max="$max_load" 'BEGIN { exit !(load >= max) }'; do sleep 30; done
  started="$(now)"
  bun test scripts/ >"$work/bun.txt" 2>&1
  python3 -I scripts/test-indexnow.py >"$work/python.txt" 2>&1
  times+=("$(python3 -c "import time; print(f'{time.monotonic() - $started:.2f}')")")
done
bun_tests="$(sed -n 's/^ *\([0-9]*\) pass$/\1/p' "$work/bun.txt")"
python_tests="$(sed -n 's/^Ran \([0-9]*\) tests* .*/\1/p' "$work/python.txt")"
median="$(printf '%s\n' "${times[@]}" | sort -n | awk '{a[NR]=$1} END {print a[int((NR+1)/2)]}')"

# Line and branch coverage of scripts/indexnow.py.
python3 -m venv "$work/venv"
"$work/venv/bin/python" -m pip install --quiet --disable-pip-version-check coverage==7.18.0
"$work/venv/bin/python" -m coverage run --branch --data-file="$work/.coverage" \
  --include=scripts/indexnow.py scripts/test-indexnow.py >/dev/null 2>&1
"$work/venv/bin/python" -m coverage json --quiet --data-file="$work/.coverage" -o "$work/python.json"
python3 -I - "$work/python.json" "$out/python-arcs.txt" >"$work/python-coverage.txt" <<'EOF'
import json, sys
data = json.load(open(sys.argv[1]))
arcs = []
for path, file in data["files"].items():
    arcs += [f"{path}:{line}" for line in file["executed_lines"]]
    arcs += [f"{path}:{a}->{b}" for a, b in file["executed_branches"]]
open(sys.argv[2], "w").write("".join(f"{arc}\n" for arc in sorted(arcs)))
t = data["totals"]
print(f"indexnow.py lines {t['covered_lines']}/{t['num_statements']}, "
      f"branches {t['covered_branches']}/{t['num_branches']}")
EOF

# Mutants of scripts/indexnow.py: each one changes one operator, constant,
# condition, loop exit, or return value, and runs scripts/test-indexnow.py.
copy "$work/python"
python3 -I - "$work/python" "$out/python-mutants.txt" <<'EOF'
import ast, copy, subprocess, sys
from pathlib import Path

repo, report = Path(sys.argv[1]), Path(sys.argv[2])
target = repo / "scripts/indexnow.py"
tree = ast.parse(target.read_text())
SWAP = {ast.Eq: ast.NotEq, ast.NotEq: ast.Eq, ast.Lt: ast.LtE, ast.LtE: ast.Lt,
        ast.Gt: ast.GtE, ast.GtE: ast.Gt, ast.In: ast.NotIn, ast.NotIn: ast.In,
        ast.Is: ast.IsNot, ast.IsNot: ast.Is, ast.Add: ast.Sub, ast.Sub: ast.Add,
        ast.Mult: ast.Div, ast.Div: ast.Mult, ast.And: ast.Or, ast.Or: ast.And}

def sites(node):
    """Yield (node, label, mutate) for each mutation site under node."""
    for child in ast.walk(node):
        if isinstance(child, ast.Compare):
            for i, op in enumerate(child.ops):
                yield child, f"{type(op).__name__}", lambda n, i=i: n.ops.__setitem__(i, SWAP[type(n.ops[i])]())
        elif isinstance(child, (ast.BinOp, ast.BoolOp)) and type(child.op) in SWAP:
            yield child, type(child.op).__name__, lambda n: setattr(n, "op", SWAP[type(n.op)]())
        elif isinstance(child, ast.Constant) and type(child.value) in (int, bool):
            yield child, f"constant {child.value!r}", lambda n: setattr(n, "value", not n.value if isinstance(n.value, bool) else n.value + 1)
        elif isinstance(child, (ast.If, ast.While)):
            yield child, "negate condition", lambda n: setattr(n, "test", ast.UnaryOp(ast.Not(), n.test))
        elif isinstance(child, ast.UnaryOp) and isinstance(child.op, ast.Not):
            yield child, "drop not", None
        elif isinstance(child, ast.Break):
            yield child, "break to continue", None
        elif isinstance(child, ast.Return) and child.value is not None:
            yield child, "return None", lambda n: setattr(n, "value", ast.Constant(None))

count = len(list(sites(tree)))
lines = []
for index in range(count):
    mutated = copy.deepcopy(tree)
    node, label, mutate = list(sites(mutated))[index]
    if mutate:
        mutate(node)
    else:
        # Replace the node in its parent: `not x` with `x`, `break` with `continue`.
        new = node.operand if isinstance(node, ast.UnaryOp) else ast.Continue()
        for parent in ast.walk(mutated):
            for field, value in ast.iter_fields(parent):
                if value is node:
                    setattr(parent, field, new)
                elif isinstance(value, list) and any(v is node for v in value):
                    value[[v is node for v in value].index(True)] = new
    target.write_text(ast.unparse(ast.fix_missing_locations(mutated)))
    # -B: a stale .pyc of an earlier mutant with the same size and second
    # would run in place of this one.
    try:
        result = subprocess.run([sys.executable, "-I", "-B", str(repo / "scripts/test-indexnow.py")],
                                capture_output=True, timeout=20).returncode
    except subprocess.TimeoutExpired:
        result = "timeout"
    state = "survived" if result == 0 else "killed"
    lines.append(f"{state}\tline {node.lineno}:{node.col_offset}\t{label}\n")
report.write_text("".join(lines))
EOF

# Line coverage of the TypeScript scripts under test, and Stryker mutants for
# each script whose tests were pruned.
bun test --coverage --coverage-reporter=lcov --coverage-dir="$work/lcov" \
  scripts/ >/dev/null 2>&1
awk '/^SF:/ { file = substr($0, 4); name = file; sub(/^.*scripts\//, "", name) } file ~ /scripts\/(check-site-audit|check-copy-slop|check-api-mcp-links|check-docs-evals)\.ts$/ && /^DA:/ {
  split(substr($0, 4), d, ","); if (d[2] > 0) print name ":" d[1] }' \
  "$work/lcov/lcov.info" | sort -t: -k1,1 -k2,2n >"$out/ts-lines.txt"

run_stryker() {
  local name="$1" mutate="$2" test_cmd="$3" output="$4"
  copy "$work/stryker-$name"
  cat >"$work/stryker-$name/stryker.config.json" <<EOF
{
  "mutate": ["$mutate"],
  "testRunner": "command",
  "commandRunner": { "command": "$test_cmd" },
  "reporters": ["json"],
  "jsonReporter": { "fileName": "$work/stryker-$name.json" },
  "concurrency": 2,
  "timeoutMS": 15000,
  "cleanTempDir": "always"
}
EOF
  (cd "$work/stryker-$name" && bunx @stryker-mutator/core@10.1.1 run stryker.config.json >"$work/stryker-$name.log" 2>&1)
  python3 -I - "$work/stryker-$name.json" "$output" <<'EOF'
import json, sys
report = json.load(open(sys.argv[1]))
rows = []
for file in report["files"].values():
    for m in file["mutants"]:
        state = "killed" if m["status"] in ("Killed", "Timeout") else m["status"].lower()
        at = m["location"]["start"]
        rows.append(f"{state}\tline {at['line']}:{at['column']}\t{m['mutatorName']}\t{m.get('replacement', '')}\n")
open(sys.argv[2], "w").write("".join(sorted(rows, key=lambda r: r.split("\t")[1:])))
EOF
}

run_stryker site-audit "scripts/check-site-audit.ts:79-96" "bun test scripts/check-site-audit.test.ts" "$out/ts-mutants.txt"
run_stryker copy-slop "scripts/check-copy-slop.ts" "bun test scripts/check-copy-slop.test.ts" "$out/copy-slop-mutants.txt"
run_stryker table-breaks "table-code-breaks.js" "bun test scripts/table-code-breaks.test.ts" "$out/table-breaks-mutants.txt"

# style.css font mutants: each one breaks one rule that keeps text in place when
# Outfit arrives late; the font swap cases that fail on it are listed.
copy "$work/css"
# Each mutant is OLD|NEW: the first OLD in style.css becomes NEW.
css_mutants=(
  ':lang(vi), :lang(ar))|:lang(vi))'
  'size-adjust: 99.3%|size-adjust: 90%'
  'size-adjust: 94.5%|size-adjust: 90%'
  '"Outfit", "Outfit Fallback", |"Outfit", '
  '"Outfit Fallback", "Outfit Arabic", |"Outfit Fallback", '
  'unicode-range: U+0021-024F|unicode-range: U+0020-024F'
  'ascent-override: 100.7%|ascent-override: 120%'
)
: >"$out/css-mutants.txt"
for mutant in "${css_mutants[@]}"; do
  python3 -I -c 'import sys; old, new = sys.argv[1].split("|"); text = open(sys.argv[2]).read()
assert old in text, old; open(sys.argv[3], "w").write(text.replace(old, new, 1))' \
    "$mutant" "$root/style.css" "$work/css/style.css"
  (cd "$work/css" && bun test scripts/font-swap-shift.test.ts >"$work/css.txt" 2>&1) || true
  failed="$(sed -n 's/^(fail) \([^ ]*\) keeps its layout.*/\1/p' "$work/css.txt" | sort | paste -sd ' ' -)"
  printf '%s\t%s\t%s\n' "$([[ -n "$failed" ]] && echo killed || echo survived)" "$mutant" "${failed:--}" >>"$out/css-mutants.txt"
done

{
  printf 'bun tests: %s, python tests: %s\n' "$bun_tests" "$python_tests"
  printf 'wall seconds: %s (median %s)\n' "${times[*]}" "$median"
  cat "$work/python-coverage.txt"
  printf 'TypeScript scripts covered lines: %s\n' "$(wc -l <"$out/ts-lines.txt" | tr -d ' ')"
  for file in python-mutants ts-mutants copy-slop-mutants table-breaks-mutants css-mutants; do
    printf '%s: %s killed of %s\n' "$file" "$(grep -c '^killed' "$out/$file.txt" || true)" "$(wc -l <"$out/$file.txt" | tr -d ' ')"
  done
} >"$out/summary.txt"
cat "$out/summary.txt"
