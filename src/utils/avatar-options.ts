import type { OptionsDescriptor } from '@dicebear/core';

type Descriptor = ReturnType<OptionsDescriptor['toJSON']>;
type Field = Descriptor[string];

/**
 * An option value as a client hands it over in JSON: a single value, a list,
 * or for weighted enums an object from value to weight.
 */
export type OptionValue =
  string | number | boolean | (string | number)[] | Record<string, number>;

export type SerializedOptions =
  { ok: true; query: string } | { ok: false; errors: string[] };

const COLOR =
  /^#?([a-fA-F0-9]{3}|[a-fA-F0-9]{4}|[a-fA-F0-9]{6}|[a-fA-F0-9]{8})$/;

/**
 * Encodes one value of a list. Colons stay literal for weights, commas in the
 * value get encoded, so the query parser splits only at the separators added
 * after encoding. Numbers go through here too, as `1e+21` would otherwise
 * reach the parser with a `+` that it reads as a space.
 */
function encode(value: string | number | boolean): string {
  return encodeURIComponent(String(value)).replace(/%3A/gi, ':');
}

function isWeights(value: OptionValue): value is Record<string, number> {
  return typeof value === 'object' && !Array.isArray(value);
}

function listOf(value: OptionValue): (string | number | boolean)[] {
  return Array.isArray(value) ? value : [value as string | number | boolean];
}

function toNumber(value: string | number | boolean): number | undefined {
  if (typeof value === 'boolean' || value === '') {
    return undefined;
  }

  const number = Number(value);

  return Number.isFinite(number) ? number : undefined;
}

function preview(values: readonly string[]): string {
  const shown = values.slice(0, 12).join(', ');

  return values.length > 12 ? `${shown}, … (${values.length} in all)` : shown;
}

function checkBounds(
  key: string,
  field: { min?: number; max?: number },
  number: number,
): string | undefined {
  if (field.min !== undefined && number < field.min) {
    return `"${key}" must be at least ${field.min}, got ${number}.`;
  }

  if (field.max !== undefined && number > field.max) {
    return `"${key}" must be at most ${field.max}, got ${number}.`;
  }

  return undefined;
}

/** Checks one option against its descriptor field, returns the problems. */
function checkField(key: string, field: Field, value: OptionValue): string[] {
  const errors: string[] = [];
  const items = isWeights(value) ? [] : listOf(value);
  const multiple = Array.isArray(value) && value.length > 1;

  if (isWeights(value) && !(field.type === 'enum' && field.weighted)) {
    return [`"${key}" does not take weights. Pass a value or a list.`];
  }

  switch (field.type) {
    case 'enum': {
      const names = isWeights(value)
        ? Object.keys(value)
        : items.map((item) => String(item));

      if (multiple && !field.list) {
        errors.push(`"${key}" takes one value, not a list.`);
      }

      if (!field.open) {
        for (const name of names) {
          if (!field.values.includes(name)) {
            errors.push(
              `"${name}" is not a value of "${key}". Allowed: ${preview(field.values)}.`,
            );
          }
        }
      }

      if (isWeights(value)) {
        for (const [name, weight] of Object.entries(value)) {
          if (typeof weight !== 'number' || !(weight >= 0)) {
            errors.push(
              `The weight of "${name}" in "${key}" must be a number of 0 or more.`,
            );
          }
        }
      }

      break;
    }

    case 'color': {
      if (multiple && !field.list) {
        errors.push(`"${key}" takes one color, not a list.`);
      }

      for (const item of items) {
        if (typeof item !== 'string' || !COLOR.test(item)) {
          errors.push(
            `"${key}" takes hex colors such as "b6e3f4" or "#b6e3f4", got ${JSON.stringify(item)}.`,
          );
        }
      }

      break;
    }

    case 'number': {
      if (multiple && !field.list) {
        errors.push(`"${key}" takes one number, not a list.`);
      }

      for (const item of items) {
        const number = toNumber(item);
        const error =
          number === undefined
            ? `"${key}" takes numbers, got ${JSON.stringify(item)}.`
            : checkBounds(key, field, number);

        if (error) {
          errors.push(error);
        }
      }

      break;
    }

    case 'range': {
      if (items.length > 2) {
        errors.push(
          `"${key}" takes a number or a range of two numbers [min, max].`,
        );
      }

      for (const item of items) {
        const number = toNumber(item);
        const error =
          number === undefined
            ? `"${key}" takes numbers, got ${JSON.stringify(item)}.`
            : checkBounds(key, field, number);

        if (error) {
          errors.push(error);
        }
      }

      break;
    }

    case 'boolean': {
      // The route reads only these two spellings, not "TRUE" or "True".
      if (items.length !== 1 || !['true', 'false'].includes(String(items[0]))) {
        errors.push(`"${key}" takes true or false.`);
      }

      break;
    }

    case 'string': {
      if (multiple && !field.list) {
        errors.push(`"${key}" takes one string, not a list.`);
      }

      break;
    }
  }

  return errors;
}

function serializeValue(field: Field, value: OptionValue): string {
  if (isWeights(value)) {
    return Object.entries(value)
      .map(([name, weight]) => `${encode(name)}:${encode(weight)}`)
      .join(',');
  }

  return listOf(value)
    .map((item) =>
      encode(field.type === 'color' ? String(item).replace(/^#/, '') : item),
    )
    .join(',');
}

/**
 * Checks options against the descriptor of a style and turns them into the
 * query string the avatar routes read. The seed goes first, so a link starts
 * with what tells avatars apart.
 *
 * The check covers what the descriptor knows: option names, enum values,
 * colors and bounds. The route validates the result once more, for the rules
 * only the options schema carries.
 */
export function serializeAvatarOptions(
  descriptor: Descriptor,
  seed: string,
  options: Record<string, OptionValue> = {},
): SerializedOptions {
  const errors: string[] = [];
  const parts = [`seed=${encodeURIComponent(seed)}`];

  for (const [key, value] of Object.entries(options)) {
    const field = Object.hasOwn(descriptor, key) ? descriptor[key] : undefined;

    if (key === 'seed') {
      errors.push('Pass the seed as its own argument, not as an option.');
      continue;
    }

    if (!field) {
      errors.push(
        `Unknown option "${key}". Call get_style_options for the options of this style.`,
      );
      continue;
    }

    const fieldErrors = checkField(key, field, value);

    if (fieldErrors.length > 0) {
      errors.push(...fieldErrors);
      continue;
    }

    const serialized = serializeValue(field, value);

    if (serialized !== '') {
      parts.push(`${encode(key)}=${serialized}`);
    }
  }

  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, query: parts.join('&') };
}
