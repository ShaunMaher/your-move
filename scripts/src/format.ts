/** Formatting for generated files; apart from bin/cli.ts so the deploy bundle holds no Prettier. */
import { format, resolveConfig } from "prettier";

/** Formats generated text with the repository's Prettier config, so it passes `format:check`. */
export async function formatAs(file: string, text: string): Promise<string> {
  const options = await resolveConfig(file);
  return format(text, { ...options, filepath: file });
}
