export const MAX_SCRIPT_LENGTH = 4096;

const ASSIGNMENT = /^const\s+([A-Za-z][A-Za-z0-9_]{0,31})\s*=\s*await\s+tools\.(server_info|capabilities|local_devices_snapshot)\(\s*\{\s*\}\s*\)$/;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const MAX_CALLS = 8;
const RESERVED = new Set(["await", "const", "constructor", "prototype", "return", "tools"]);

type DeviceSummary = { available: false } | {
	available: true;
	ageSeconds: number;
	onlineAndroid: number;
	onlineIos: number;
};

export function runCodeMode(script: string, version: string, readDeviceSummary: () => DeviceSummary): unknown {
	if (script.length === 0 || script.length > MAX_SCRIPT_LENGTH) {
		throw new Error("Code Mode script must contain 1 to 4096 characters.");
	}

	// This is a tiny data grammar, not JavaScript. User-supplied code is never executed.
	const statements = script.split(";").map(part => part.trim());
	if (statements.at(-1) === "") {
		statements.pop();
	}
	const last = statements.pop();
	if (!last?.startsWith("return ") || statements.length < 1 || statements.length > MAX_CALLS) {
		throw new Error("Use one to eight tool calls followed by a return statement.");
	}

	const calls = new Map<string, string>();
	for (const statement of statements) {
		const match = ASSIGNMENT.exec(statement);
		if (!match || RESERVED.has(match[1]) || calls.has(match[1])) {
			throw new Error("Only unique assignments to allowlisted metadata calls are supported.");
		}
		calls.set(match[1], match[2]);
	}

	const expression = last.slice("return ".length).trim();
	const list = expression.startsWith("[") && expression.endsWith("]");
	const names = list ? expression.slice(1, -1).split(",").map(part => part.trim()) : [expression];
	if (names.length > MAX_CALLS || names.some(name => !IDENTIFIER.test(name) || !calls.has(name))) {
		throw new Error("Return one assigned name or a list of up to eight assigned names.");
	}

	// Validate the complete program before reading its fixed allowlist.
	const results = names.map(name => {
		switch (calls.get(name)) {
			case "server_info": return { service: "mobile-mcp", version };
			case "local_devices_snapshot": return readDeviceSummary();
			default: return { metadataOnly: true, toolCalls: ["server_info", "capabilities", "local_devices_snapshot"] };
		}
	});
	return list ? results : results[0];
}
