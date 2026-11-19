import type { InvokeSpec } from "../types";

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

export function pickExpression(invoke: InvokeSpec): string {
  switch (invoke.kind) {
    case "function":
      assertIdentifier(invoke.name);
      return invoke.name;
    case "static-method":
      assertIdentifier(invoke.className);
      return `${invoke.className}[${JSON.stringify(invoke.methodName)}]`;
    case "instance-method":
      assertIdentifier(invoke.className);
      return `function (...__a) { const __receiver = Object.create(${invoke.className}.prototype); return ${invoke.className}.prototype[${JSON.stringify(invoke.methodName)}].apply(__receiver, __a); }`;
    case "object-method":
      assertIdentifier(invoke.objectName);
      return `function (...__a) { return ${invoke.objectName}[${JSON.stringify(invoke.methodName)}].apply(${invoke.objectName}, __a); }`;
  }
}

function assertIdentifier(name: string): void {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`Cannot call "${name}" from the sandbox.`);
  }
}
