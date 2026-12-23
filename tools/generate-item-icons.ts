import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");

function data(url: string, digest?: string) {
  const bytes = execFileSync("curl", [
    "--fail", "--silent", "--show-error", "--max-time", "40", "--retry", "1", url
  ], { windowsHide: true, maxBuffer: 8388608 });
  if (digest && createHash("sha256").update(bytes).digest("hex") !== digest)
    throw Error("Unexpected item registry data: " + url);
  return JSON.parse(bytes.toString("utf8"));
}

function stableTag(version: string) {
  const prefix = "refs/tags/v" + version + ".";
  const refs: { ref: string }[] = data("https://api.github.com/repos/Mojang/bedrock-samples/git/matching-refs/tags/v" + version + ".");
  const builds = refs.map(({ ref }) => ref.slice(prefix.length)).filter(id => /^\d+$/.test(id));
  if (!builds.length) throw Error("No stable Mojang samples for " + version);
  return "v" + version + "." + Math.max(...builds.map(Number));
}

type Item = { name: string };
type RuntimeItem = Item & { id: number };

function itemIcons(items: Item[], runtime: RuntimeItem[]) {
  const ids = new Map(runtime.map(item => [item.name, item.id]));
  const result: Record<string, number> = {};
  const used = new Set<number>();
  if (!items.length || ids.size !== runtime.length) throw Error("Invalid item registry");
  for (const name of new Set([...items.map(item => item.name), "minecraft:written_book"])) {
    const id = ids.get(name);
    if (!/^minecraft:[a-z0-9_]+$/.test(name) || id === undefined || !Number.isInteger(id) || id < -32768 || id > 32767 || used.has(id))
      throw Error("Missing or invalid runtime item ID: " + name);
    used.add(id);
    result[name] = id;
  }
  return result;
}

function generateItemIcons() {
  const { minEngineVersion: version } = JSON.parse(readFileSync(join(root, "bedrock.json"), "utf8"));
  if (!/^1\.\d+\.\d+$/.test(version)) throw Error("Invalid Bedrock version");
  const verified = version === "1.26.70";
  const tag = verified ? "v1.26.70.3" : stableTag(version);
  const suffix = version.slice(2).replace(".", "_");
  const vanilla = data(
    `https://raw.githubusercontent.com/Mojang/bedrock-samples/${tag}/metadata/vanilladata_modules/mojang-items.json`,
    verified ? "dabfa57e5f607236d6c555a53ff243fa1575cdece1843cc7cd2f9a652b850790" : undefined
  );
  const runtime = data(
    `https://raw.githubusercontent.com/GeyserMC/Geyser/master/core/src/main/resources/bedrock/runtime_item_states.${suffix}.json`,
    verified ? "09816c509563585c7cea9eb1ab5eaac5f346477ff00181646ecd95735499cb7c" : undefined
  );
  const icons = itemIcons(vanilla.data_items, runtime);
  const declaration = "export const itemIcons: Readonly<Record<string, number | undefined>> = ";
  writeFileSync(join(root, "behavior_pack/scripts/itemIcons.ts"), declaration + JSON.stringify(icons, null, 2) + ";\n");
  console.log("Generated", Object.keys(icons).length, "item icons for Bedrock", version);
}

generateItemIcons();
