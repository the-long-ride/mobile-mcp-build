import { expect, test } from "@playwright/test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createMcpServer } from "../src/server";
import { Mobilecli } from "../src/mobilecli";

const metadataScript = [
	"const info = await tools.server_info({});",
	"const caps = await tools.capabilities({});",
	"return [info, caps];",
].join("\n");

test("Code Mode is opt-in and separate from direct device tools", async () => {
	let baseline: string[] = [];
	for (const enabled of [false, true, false]) {
		const server = enabled ? createMcpServer({ codeMode: true }) : createMcpServer();
		const client = new Client({ name: "code-mode-test", version: "1.0.0" });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		try {
			await server.connect(serverTransport);
			await client.connect(clientTransport);
			const listed = await client.listTools();
			const names = listed.tools.map(tool => tool.name).sort();
			if (!baseline.length) {
				baseline = names;
				expect(baseline).toContain("mobile_list_available_devices");
				expect(baseline).not.toContain("code_mode");
			}
			expect(names).toEqual(enabled ? [...baseline, "code_mode"].sort() : baseline);
			if (enabled) {
				const call = (script: string) => client.callTool({ name: "code_mode", arguments: { script } });
				const result = await call(metadataScript);
				const content = result.content as { type: string; text: string }[];
				expect(result.isError).not.toBe(true);
				expect(JSON.parse(content[0].text)).toEqual([
					{ service: "mobile-mcp", version: expect.any(String) },
					{ metadataOnly: true, toolCalls: ["server_info", "capabilities", "local_devices_snapshot"] },
				]);
				for (const script of [
					"const x = await tools.mobile_list_available_devices({}); return x;",
					"const x = await tools.local_devices_snapshot({ device: 'other' }); return x;",
					"const x = await tools.server_info({}); return x.constructor;",
					"const x = await tools.server_info({ target: 'anything' }); return x;",
					"const x = await tools.server_info({}); return missing;",
					metadataScript + " extra();",
				]) {
					expect((await call(script)).isError).toBe(true);
				}
			}
		} finally {
			await client.close();
			await server.close();
		}
	}
});

test("Code Mode reports only a fresh session-local device summary from an explicit direct read", async () => {
	const server = createMcpServer({ codeMode: true });
	const client = new Client({ name: "code-mode-device-fixture", version: "1.0.0" });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const calls: string[] = [];
	const originalVersion = Mobilecli.prototype.getVersion;
	const originalDevices = Mobilecli.prototype.getDevices;
	const clock = performance.now.bind(performance);
	let fail = false;
	let advance = 0;
	const clockDescriptor = Object.getOwnPropertyDescriptor(performance, "now");

	Mobilecli.prototype.getVersion = () => "fixture-version";
	Mobilecli.prototype.getDevices = () => {
		calls.push("devices");
		if (fail) {
			throw new Error("private diagnostic");
		}
		const device = { id: "private-id", name: "private-name", version: "private-version", state: "online" as const };
		return { status: "ok", data: { devices: [
			{ ...device, platform: "android", type: "emulator" },
			{ ...device, platform: "ios", type: "simulator" },
			{ ...device, platform: "ios", type: "real", provider: { type: "mobilefleet" } },
			{ ...device, platform: "android", type: "real", state: "offline" },
		] } };
	};
	Object.defineProperty(performance, "now", { configurable: true, value: () => clock() + advance });

	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		const read = async (script = "const d = await tools.local_devices_snapshot({}); return d;") => {
			const result = await client.callTool({ name: "code_mode", arguments: { script } });
			expect(result.isError).not.toBe(true);
			return JSON.parse((result.content as { type: string; text: string }[])[0].text);
		};
		const list = () => client.callTool({ name: "mobile_list_available_devices", arguments: {} });

		expect(await read()).toEqual({ available: false });
		expect(calls).toEqual([]);
		expect((await list()).isError).not.toBe(true);
		const result = await read("const info = await tools.server_info({}); const d = await tools.local_devices_snapshot({}); return [info, d];");
		expect(result).toEqual([
			{ service: "mobile-mcp", version: expect.any(String) },
			{ available: true, ageSeconds: expect.any(Number), onlineAndroid: 1, onlineIos: 1 },
		]);
		expect(JSON.stringify(result)).not.toContain("private");
		expect(calls).toEqual(["devices"]);

		const freshServer = createMcpServer({ codeMode: true });
		const freshClient = new Client({ name: "separate-session", version: "1.0.0" });
		const [freshClientTransport, freshServerTransport] = InMemoryTransport.createLinkedPair();
		try {
			await freshServer.connect(freshServerTransport);
			await freshClient.connect(freshClientTransport);
			const result = await freshClient.callTool({ name: "code_mode", arguments: {
				script: "const d = await tools.local_devices_snapshot({}); return d;",
			} });
			expect(result.isError).not.toBe(true);
			expect(JSON.parse((result.content as { text: string }[])[0].text)).toEqual({ available: false });
		} finally {
			await freshClient.close();
			await freshServer.close();
		}
		expect(calls).toEqual(["devices"]);

		advance = 121_000;
		expect(await read()).toEqual({ available: false });
		expect((await list()).isError).not.toBe(true);
		fail = true;
		expect((await list()).isError).toBe(true);
		expect(await read()).toEqual({ available: false });
		expect(calls).toEqual(["devices", "devices", "devices"]);
	} finally {
		Mobilecli.prototype.getVersion = originalVersion;
		Mobilecli.prototype.getDevices = originalDevices;
		if (clockDescriptor) {
			Object.defineProperty(performance, "now", clockDescriptor);
		} else {
			Reflect.deleteProperty(performance, "now");
		}
		await client.close();
		await server.close();
	}
});
