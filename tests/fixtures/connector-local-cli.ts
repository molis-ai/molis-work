import type { TestContext } from "node:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync, existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/**
 * An official client the person already installed: a program on `PATH`. It keeps its sign-in and call history in its own state directory
 * (`CLI_FIXTURE_STATE`, inherited like any other setting of the person's), and exits when it runs inside the Home or sees an inherited
 * `*_SECRET` (the marker this sets) or any `MOLIS_WORK_*` name, so a test that reaches its account proves the client ran in the person's directory with the person's
 * environment and without the Host's own. Every start is recorded before those checks, so a test that expects no start sees one even
 * when the client was also given the wrong directory or environment.
 */
export function useLocalCli(t: TestContext, home: string, binary: string, script: string) {
  const bin = join(home, "person-bin"), state = join(home, "person-cli-state"); mkdirSync(bin, { recursive: true }); mkdirSync(state, { recursive: true });
  const program = join(bin, binary), homes = [home, realpathSync(home)];
  writeFileSync(program, `#!${realpathSync(process.execPath)}
import fs from 'node:fs';import path from 'node:path';
const own=process.env.CLI_FIXTURE_STATE,args=process.argv.slice(2),command=args.join(' ');
fs.appendFileSync(path.join(own,'calls.jsonl'),JSON.stringify(args)+'\\n');
if(process.env.ASC_PRIVATE_HOST_SECRET||Object.keys(process.env).some(name=>name.startsWith('MOLIS_WORK_')))process.exit(9);
if(${JSON.stringify(homes)}.includes(path.resolve(process.cwd())))process.exit(8);
${script}`, { mode: 0o755 });
  // A second client in the same Home shares the directory and the environment the first one set (and restores).
  if (process.env.CLI_FIXTURE_STATE !== state) {
    const prior = { PATH: process.env.PATH, CLI_FIXTURE_STATE: process.env.CLI_FIXTURE_STATE, ASC_PRIVATE_HOST_SECRET: process.env.ASC_PRIVATE_HOST_SECRET };
    process.env.PATH = bin + delimiter + (prior.PATH ?? ""); process.env.CLI_FIXTURE_STATE = state; process.env.ASC_PRIVATE_HOST_SECRET = "must-not-reach-the-client";
    t.after(() => { for (const [name, value] of Object.entries(prior)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  }
  return { program, state,
    calls: (): string[][] => existsSync(join(state, "calls.jsonl")) ? readFileSync(join(state, "calls.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(row => JSON.parse(row)) : [] };
}

/** The Vercel client: a PTY login that prints a prompt and records its pid, then `whoami` and one project listing. */
export function useLocalVercel(t: TestContext, home: string) {
  const client = useLocalCli(t, home, "vercel", `
if(args[0]==='--version'){process.stdout.write('Vercel CLI 1.2.3');process.exit(0);}
if(args[0]==='login'){
 fs.writeFileSync(path.join(own,'login.pid'),String(process.pid));
 process.stdin.setRawMode(true);process.stdout.write('Enter fixture login:');
 process.stdin.on('data',data=>{process.stdout.write(data);if(data.includes(13)){fs.writeFileSync(path.join(own,'identity'),'local-account',{mode:0o600});process.exit(0);}});
}else if(!fs.existsSync(path.join(own,'identity')))process.exit(2);
else if(args[0]==='whoami')process.stdout.write(fs.readFileSync(path.join(own,'identity')));
else if(command==='project ls --format=json')process.stdout.write(JSON.stringify({projects:[{name:'local-client-project'}]}));
else process.exit(3);`);
  return { ...client, input: { service_id: "vercel", display_name: "Local Vercel" }, loginPid: () => Number(readFileSync(join(client.state, "login.pid"), "utf8")) };
}
