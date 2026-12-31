/**
 * Standard JSON Schema validator used for both type recognition and public
 * schema checks. The CLI evaluates backend schemas as written: no type
 * coercion, no default filling, no silent removal of extra fields.
 */
import AjvModule, { type ValidateFunction } from "ajv";

export interface JsonSchemaValidator {
  compile(schema: Record<string, unknown>): ValidateFunction;
}

interface AjvConstructor {
  new (options?: object): JsonSchemaValidator;
}

const Ajv = AjvModule as unknown as AjvConstructor;

export function createJsonSchemaValidator(): JsonSchemaValidator {
  return new Ajv({
    strict: false,
    allErrors: false,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
  });
}
