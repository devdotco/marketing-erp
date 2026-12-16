import type { AgentInput } from "@/lib/agent-metadata";

/**
 * The Run modal's form logic (components/ui/RunModal.tsx), pulled out so a run started from
 * somewhere other than the modal — SalesDeveloper starting an outbound play
 * (lib/salesdev/plays.ts) — builds exactly the input a person clicking "Run with these inputs"
 * would. Pure: no React, no fetch.
 */

/** The form's starting values: the saved AgentConfig.config value, else the field's default, else
 * "false" for a checkbox and "" for anything else. Every value is a string, as a form field is. */
export function buildRunFormValues(
  inputs: AgentInput[],
  savedConfig: Record<string, unknown>,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const input of inputs) {
    if (savedConfig[input.key] !== undefined) {
      values[input.key] = String(savedConfig[input.key]);
    } else if (input.defaultValue !== undefined) {
      values[input.key] = input.defaultValue;
    } else if (input.type === "boolean") {
      values[input.key] = "false";
    } else {
      values[input.key] = "";
    }
  }
  return values;
}

/** What the modal posts as `input`: booleans and numbers coerced, everything else as typed. */
export function coerceRunFormValues(
  inputs: AgentInput[],
  values: Record<string, string>,
): Record<string, unknown> {
  const coerced: Record<string, unknown> = {};
  for (const input of inputs) {
    const raw = values[input.key] ?? "";
    if (input.type === "boolean") {
      coerced[input.key] = raw === "true";
    } else if (input.type === "number") {
      coerced[input.key] = raw === "" ? undefined : Number(raw);
    } else {
      coerced[input.key] = raw;
    }
  }
  return coerced;
}
