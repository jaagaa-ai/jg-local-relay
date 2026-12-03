// A MEMBER'S QUESTION RUNS IN AN EMPTY ROOM.
//
// What is tested is the command line itself, because that is where the room is
// made: the model can be told anything, but a tool that was never loaded cannot
// be talked into existence.
import { readdirSync, mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A stand-in `claude` ahead of the real one on PATH: it records what it was
// given (argv, folder, stdin) and answers like the CLI's stream-json.
const stubDir = mkdtempSync(join(tmpdir(), 'member-run-'));
const record = join(stubDir, 'seen.json');
writeFileSync(join(stubDir, 'claude'), `#!/usr/bin/env node
let input = ''; process.stdin.on('data', (d) => input += d); process.stdin.on('end', () => {
  require('fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), stdin: input, files: require('fs').readdirSync(process.cwd()) }));
  console.log(JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] }));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'Try printing the list first.', num_turns: 1 }));
});
`);
chmodSync(join(stubDir, 'claude'), 0o755);
process.env.PATH = `${stubDir}:${process.env.PATH}`;
const { buildAgentRun, MEMBER_RULES, TEXT_RULES, answerRoom, makeEditorCommands } = await import('../src/editor/commands.js');

let fails = 0;
const is = (what, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log((ok ? '  ok   ' : '  FAIL ') + what + (ok ? '' : ` (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`));
};
console.log('member-run');

const mcp = JSON.stringify({ mcpServers: { workspace: { type: 'http', url: 'https://x.example/api/mcp' } } });
const base = { cli: 'claude', prompt: 'what is open on my record?', convId: null, convName: null, resume: false, started: false, model: 'sonnet', meter: true, mcpCfg: mcp, effort: 'low' };

const m = buildAgentRun({ ...base, restricted: true });
const ti = m.argv.indexOf('--tools');
is('a member run names its built-in tools', ti >= 0, true);
is('  and the list is empty', m.argv[ti + 1], '');
is('  what follows the empty list is a flag, not swallowed by it', String(m.argv[ti + 2] || '--').startsWith('--'), true);
is('  it carries no deny list (nothing is there to deny)', m.argv.includes('--disallowed-tools'), false);
is('  no shell rule appears anywhere on the line', m.argv.some((x) => /Bash/.test(String(x))), false);
is('  it still reaches the workspace, and only the workspace', [m.argv.includes('--mcp-config'), m.argv.includes('--strict-mcp-config')], [true, true]);
is('  none of the machine owner\'s own setup', m.argv.includes('--disable-slash-commands'), true);
is('  the question is not an argument', m.argv.includes(base.prompt), false);

const a = buildAgentRun({ ...base, restricted: false });
is('an admin run keeps its tools', a.argv.includes('--tools'), false);
is('  behind the deny list', a.argv.includes('--disallowed-tools') && a.argv.includes('Bash(rm *)'), true);

is('the member rules say read only', /READ ONLY/.test(MEMBER_RULES), true);
is('  and own records only', /THEIR OWN RECORDS/.test(MEMBER_RULES), true);
is('  and that a member cannot rewrite them', /nothing\s+the member writes can change them/.test(MEMBER_RULES.replace(/\n/g, ' ')), true);

// AN APP'S QUESTION (agent.answer): no built-in tools AND no MCP server at all.
const t = buildAgentRun({ ...base, mcpCfg: null, restricted: true });
const tt = t.argv.indexOf('--tools');
is('a text-only run names its built-in tools, and the list is empty', [tt >= 0, t.argv[tt + 1]], [true, '']);
is('  it is given no MCP config', t.argv.includes('--mcp-config'), false);
is('  and refuses the machine owner\'s own MCP servers', t.argv.includes('--strict-mcp-config'), true);
is('  no deny list, no shell rule', [t.argv.includes('--disallowed-tools'), t.argv.some((x) => /Bash/.test(String(x)))], [false, false]);
is('  none of the owner\'s setup', t.argv.includes('--disable-slash-commands') && t.argv.join(' ').includes('--setting-sources project'), true);
const ad = buildAgentRun({ ...base, mcpCfg: null, restricted: false });
is('an admin run with no config is unchanged (no strict flag added)', ad.argv.includes('--strict-mcp-config'), false);
is('the text rules say no tools', /YOU ANSWER IN TEXT ONLY/.test(TEXT_RULES), true);
const room = answerRoom();
is('a text-only run works in a fresh empty folder', readdirSync(room).length, 0);
is('  a new one each run', answerRoom() !== room, true);

// The commands themselves, with the CLI swapped for a recorder: what reaches
// the machine is what is checked.
const cmds = makeEditorCommands({ ws: null, getWs: () => null, version: 'test' });
is('agent.answer exists under its own name', typeof cmds.table['agent.answer'], 'function');
const frames = [];
const ctx = { send: (f) => frames.push(f) };
const res = await cmds.table['agent.answer']({
  prompt: 'why does my loop stop early?', systemPrompt: 'You are a patient tutor.',
  history: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hello' }],
  // Everything below would widen an admin's run; an app's run ignores it all.
  apiBase: 'https://ws.example', apiToken: 'jgt_secret', app: 'intake', cli: 'codex',
  attachments: [{ name: 'a.png', url: 'https://ws.example/a.png' }], project: 'p', askedBy: 'app:x',
  restricted: false, textOnly: false, timeoutMs: 10000,
}, ctx);
const seen = JSON.parse(readFileSync(record, 'utf8'));
is('agent.answer runs and returns the answer', [res.ok, res.output], [true, 'Try printing the list first.']);
const st = seen.argv.indexOf('--tools');
is('  the CLI it starts has an empty tool list', [st >= 0, seen.argv[st + 1]], [true, '']);
is('  no MCP config reaches it, strict on', [seen.argv.includes('--mcp-config'), seen.argv.includes('--strict-mcp-config')], [false, true]);
is('  the credential never reaches the CLI', JSON.stringify(seen).includes('jgt_secret'), false);
is('  it is claude even when another CLI was asked for', res.cli, 'claude');
is('  in an empty folder of its own, not a checkout', [seen.files.length, /jg-relay-answer-/.test(seen.cwd)], [0, true]);
is('  the text rules lead, then the app\'s instruction, then the talk', [seen.stdin.startsWith(TEXT_RULES), seen.stdin.includes('You are a patient tutor.'), /User: hi[\s\S]*Assistant: hello[\s\S]*User: why does my loop/.test(seen.stdin)], [true, true, true]);
is('  no admin brief and no member brief', [/README|API base/.test(seen.stdin), seen.stdin.includes(MEMBER_RULES)], [false, false]);
const askRes = await cmds.table['agent.ask']({ prompt: 'x', textOnly: true, timeoutMs: 10000 }, ctx).then(() => 'ran', (e) => String(e.message));
console.log('    agent.ask said: ' + askRes); is('agent.ask cannot be turned into a text run (it refuses with no workspace)', askRes !== 'ran', true);

if (fails) { console.error(`${fails} failed`); process.exit(1); }
console.log('  all good');
