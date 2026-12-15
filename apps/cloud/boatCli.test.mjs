import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { boatDriver } from "./boat.mjs";
import { boatSetup } from "./boatSetup.mjs";
import { resetBoot } from "./boatSetupGuest.mjs";

test("non-interactive Boat returns JSON for both readiness and owner test commands", async () => {
  const probes = [];
  const boat = async (op, vm, ...args) => {
    assert.equal(op, "exec");
    assert.equal(vm, "bx_sample");
    if (args.includes("--detach")) return '{"processId":42}';
    if (args.includes("--status")) return '{"running":true}';
    const argv = args.slice(args.indexOf("--") + 1);
    const script = argv[2] ?? "";
    let stdout = "";
    if (script.includes("printf ready") || script.includes("printf passed")) {
      assert(args.slice(0, args.indexOf("--")).includes("--json"));
      assert.equal(argv[0], "sh");
      stdout = script.includes("printf ready") ? "ready" : "passed";
      probes.push(stdout);
    }
    return JSON.stringify({ exitCode: 0, stdout, success: true });
  };
  const machine = { id: "sample", provider: "bx_sample", kind: "task", config: {
    repositories: [{ repo: "", startup: [{ command: "serve", port: 8123, timeout: 5 }] }],
  } };
  const setup = boatSetup(boat, machine.provider, machine, { checkpoint() {}, upload() {} });
  await setup.startup();
  assert(await boatDriver(null, boat).testTask(machine, "true"));
  assert.deepEqual(probes, ["ready", "passed"]);
});

test("protected desktop processes do not block reset but a listener on the requested port does", () => {
  execFileSync("python3", ["-I", "-c", `import socket, sys
from pathlib import Path
from unittest.mock import patch, Mock
script = sys.argv[1]
process = Mock()
process.__truediv__ = Mock(side_effect=PermissionError)
with patch.object(Path,"glob",return_value=[process]), patch.object(Path,"unlink"), socket.socket() as listener:
    sys.argv=["reset", "test"]
    exec(script)
    listener.bind(("127.0.0.1",0))
    listener.listen()
    sys.argv.append(str(listener.getsockname()[1]))
    try:
        exec(script)
    except SystemExit as e:
        assert e.code == 1
    else:
        raise AssertionError("Reset accepted a busy port")`, resetBoot]);
});
