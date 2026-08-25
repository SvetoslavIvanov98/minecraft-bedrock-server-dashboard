import { spawn } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';

interface SuiteDefinition {
  id: string;
  name: string;
  tier: string;
  target: string;
}

interface SuiteResult {
  suite: SuiteDefinition;
  passed: boolean;
  testCount: number;
  passedTests: number;
  failedTests: number;
  durationMs: number;
  output: string;
}

const ALL_SUITES: SuiteDefinition[] = [
  {
    id: 'unit',
    name: 'Unit Tests',
    tier: 'Unit',
    target: 'tests/unit',
  },
  {
    id: 'integration',
    name: 'Integration Tests',
    tier: 'Integration',
    target: 'tests/integration',
  },
  {
    id: 'adversarial',
    name: 'Adversarial & Stress Tests',
    tier: 'Adversarial',
    target: 'tests/adversarial',
  },
  {
    id: 'tier1',
    name: 'E2E Tier 1: Feature Coverage',
    tier: 'E2E Tier 1',
    target: 'tests/e2e/tier1_features.test.ts',
  },
  {
    id: 'tier2',
    name: 'E2E Tier 2: Boundary & Corner Cases',
    tier: 'E2E Tier 2',
    target: 'tests/e2e/tier2_boundaries.test.ts',
  },
  {
    id: 'tier3',
    name: 'E2E Tier 3: Cross-Feature Combinations',
    tier: 'E2E Tier 3',
    target: 'tests/e2e/tier3_combinations.test.ts',
  },
  {
    id: 'tier4',
    name: 'E2E Tier 4: Real-World Scenarios',
    tier: 'E2E Tier 4',
    target: 'tests/e2e/tier4_realworld.test.ts',
  },
];

// ANSI Color Helpers
const colors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  bgRed: '\x1b[41m',
  bgGreen: '\x1b[42m',
};

function parseCliArgs(): SuiteDefinition[] {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--all')) {
    return ALL_SUITES;
  }

  const selected: SuiteDefinition[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i].toLowerCase();

    if (arg === '--unit') {
      selected.push(...ALL_SUITES.filter((s) => s.id === 'unit'));
    } else if (arg === '--integration') {
      selected.push(...ALL_SUITES.filter((s) => s.id === 'integration'));
    } else if (arg === '--adversarial') {
      selected.push(...ALL_SUITES.filter((s) => s.id === 'adversarial'));
    } else if (arg === '--e2e') {
      selected.push(...ALL_SUITES.filter((s) => s.id.startsWith('tier')));
    } else if (arg === '--tier1' || (arg === '--tier' && args[i + 1] === '1')) {
      selected.push(...ALL_SUITES.filter((s) => s.id === 'tier1'));
    } else if (arg === '--tier2' || (arg === '--tier' && args[i + 1] === '2')) {
      selected.push(...ALL_SUITES.filter((s) => s.id === 'tier2'));
    } else if (arg === '--tier3' || (arg === '--tier' && args[i + 1] === '3')) {
      selected.push(...ALL_SUITES.filter((s) => s.id === 'tier3'));
    } else if (arg === '--tier4' || (arg === '--tier' && args[i + 1] === '4')) {
      selected.push(...ALL_SUITES.filter((s) => s.id === 'tier4'));
    } else if (arg === '--suite' && args[i + 1]) {
      const suiteName = args[i + 1].toLowerCase();
      selected.push(...ALL_SUITES.filter((s) => s.id === suiteName || s.tier.toLowerCase().includes(suiteName)));
    }
  }

  return selected.length > 0 ? Array.from(new Set(selected)) : ALL_SUITES;
}

function resolveVitestExecutable(): { cmd: string; args: string[] } {
  const root = process.cwd();
  const localVitestMjs = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');

  if (fs.existsSync(localVitestMjs)) {
    return {
      cmd: process.execPath,
      args: [localVitestMjs, 'run'],
    };
  }

  // Fallback to npx
  const isWindows = process.platform === 'win32';
  return {
    cmd: isWindows ? 'npx.cmd' : 'npx',
    args: ['vitest', 'run'],
  };
}

async function runSuite(suite: SuiteDefinition): Promise<SuiteResult> {
  const startTime = Date.now();
  const { cmd, args } = resolveVitestExecutable();
  const fullArgs = [...args, suite.target];

  return new Promise<SuiteResult>((resolve) => {
    let stdout = '';
    let stderr = '';

    const child = spawn(cmd, fullArgs, {
      cwd: process.cwd(),
      env: { ...process.env, CI: 'true' },
      shell: false,
    });

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('close', (code) => {
      const durationMs = Date.now() - startTime;
      const combinedOutput = stdout + '\n' + stderr;

      // Extract test counts from vitest output
      // Example line: "Tests  25 passed (25)"
      // Or: "Tests  2 failed | 23 passed (25)"
      let passedTests = 0;
      let failedTests = 0;
      let testCount = 0;

      const testsMatch = combinedOutput.match(/Tests\s+(?:(\d+)\s+failed\s+\|\s+)?(?:(\d+)\s+passed)?(?:\s+\((\d+)\))?/);
      if (testsMatch) {
        failedTests = testsMatch[1] ? parseInt(testsMatch[1], 10) : 0;
        passedTests = testsMatch[2] ? parseInt(testsMatch[2], 10) : 0;
        testCount = testsMatch[3] ? parseInt(testsMatch[3], 10) : passedTests + failedTests;
      } else {
        // Fallback: check pass/fail
        if (code === 0) {
          passedTests = 1;
          testCount = 1;
        } else {
          failedTests = 1;
          testCount = 1;
        }
      }

      const passed = code === 0 && failedTests === 0;

      resolve({
        suite,
        passed,
        testCount,
        passedTests,
        failedTests,
        durationMs,
        output: combinedOutput,
      });
    });

    child.on('error', (err) => {
      resolve({
        suite,
        passed: false,
        testCount: 0,
        passedTests: 0,
        failedTests: 1,
        durationMs: Date.now() - startTime,
        output: `Failed to spawn test runner: ${err.message}`,
      });
    });
  });
}

function pad(str: string, length: number, align: 'left' | 'right' = 'left'): string {
  // Strip ANSI color codes for proper length calculation
  const cleanStr = str.replace(/\x1b\[[0-9;]*m/g, '');
  const diff = length - cleanStr.length;
  if (diff <= 0) return str;
  return align === 'left' ? str + ' '.repeat(diff) : ' '.repeat(diff) + str;
}

function printSummaryTable(results: SuiteResult[]): void {
  console.log('\n' + colors.bold + colors.cyan + '=================================================================================================' + colors.reset);
  console.log(colors.bold + colors.cyan + '                     MINECRAFT BEDROCK DASHBOARD — TEST SUITE EXECUTION SUMMARY                  ' + colors.reset);
  console.log(colors.bold + colors.cyan + '=================================================================================================' + colors.reset);

  const colTier = 38;
  const colTarget = 34;
  const colTests = 8;
  const colTime = 10;
  const colStatus = 8;

  const header = `| ${pad('Suite / Tier', colTier)} | ${pad('Target File / Path', colTarget)} | ${pad('Tests', colTests, 'right')} | ${pad('Duration', colTime, 'right')} | ${pad('Status', colStatus)} |`;
  const divider = `|${'-'.repeat(colTier + 2)}|${'-'.repeat(colTarget + 2)}|${'-'.repeat(colTests + 2)}|${'-'.repeat(colTime + 2)}|${'-'.repeat(colStatus + 2)}|`;

  console.log(colors.bold + header + colors.reset);
  console.log(divider);

  let totalTests = 0;
  let totalPassed = 0;
  let totalFailed = 0;
  let totalDurationMs = 0;

  for (const r of results) {
    totalTests += r.testCount;
    totalPassed += r.passedTests;
    totalFailed += r.failedTests;
    totalDurationMs += r.durationMs;

    const statusBadge = r.passed
      ? colors.green + colors.bold + 'PASS' + colors.reset
      : colors.red + colors.bold + 'FAIL' + colors.reset;

    const timeStr = `${(r.durationMs / 1000).toFixed(2)}s`;
    const testsStr = `${r.passedTests}/${r.testCount}`;

    console.log(
      `| ${pad(r.suite.name, colTier)} | ${pad(r.suite.target, colTarget)} | ${pad(testsStr, colTests, 'right')} | ${pad(timeStr, colTime, 'right')} | ${pad(statusBadge, colStatus)} |`
    );
  }

  console.log(divider);

  const totalTimeStr = `${(totalDurationMs / 1000).toFixed(2)}s`;
  const totalTestsStr = `${totalPassed}/${totalTests}`;
  const overallStatus = totalFailed === 0
    ? colors.green + colors.bold + 'ALL PASS' + colors.reset
    : colors.red + colors.bold + `${totalFailed} FAIL` + colors.reset;

  const footer = `| ${pad(colors.bold + 'TOTALS (' + results.length + ' Suites)' + colors.reset, colTier)} | ${pad('Full Test Pyramid', colTarget)} | ${pad(totalTestsStr, colTests, 'right')} | ${pad(totalTimeStr, colTime, 'right')} | ${pad(overallStatus, colStatus)} |`;
  console.log(footer);
  console.log(colors.cyan + '=================================================================================================\n' + colors.reset);
}

export async function runAllTests(): Promise<void> {
  const suitesToRun = parseCliArgs();

  console.log(colors.bold + colors.magenta + '\n[Test Orchestrator] Starting Bedrock Dashboard Test Pipeline...' + colors.reset);
  console.log(colors.dim + `[Test Orchestrator] Executing ${suitesToRun.length} test suite(s)...\n` + colors.reset);

  const results: SuiteResult[] = [];

  for (const suite of suitesToRun) {
    process.stdout.write(colors.cyan + `▶ Running ${colors.bold}${suite.name}${colors.reset}${colors.cyan} (${suite.target})... ` + colors.reset);
    const result = await runSuite(suite);
    results.push(result);

    if (result.passed) {
      console.log(colors.green + `✔ PASSED (${result.passedTests} tests in ${(result.durationMs / 1000).toFixed(2)}s)` + colors.reset);
    } else {
      console.log(colors.red + `✖ FAILED (${result.failedTests} failed in ${(result.durationMs / 1000).toFixed(2)}s)` + colors.reset);
      console.log(colors.dim + result.output + colors.reset);
    }
  }

  printSummaryTable(results);

  const hasFailures = results.some((r) => !r.passed);
  if (hasFailures) {
    console.error(colors.bold + colors.red + '✖ Test execution failed: One or more test suites reported errors.\n' + colors.reset);
    process.exit(1);
  } else {
    console.log(colors.bold + colors.green + '✔ Test execution successful: All test suites passed cleanly with 100% pass rate.\n' + colors.reset);
    process.exit(0);
  }
}

// Direct Execution
const isMain =
  process.argv[1] &&
  (process.argv[1].endsWith('run-all-tests.ts') ||
    process.argv[1].endsWith('run-all-tests.js') ||
    import.meta.url === `file://${process.argv[1]}`);

if (isMain) {
  runAllTests().catch((err) => {
    console.error('[Test Orchestrator] Fatal error:', err);
    process.exit(1);
  });
}
