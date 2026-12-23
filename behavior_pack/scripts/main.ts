import {
  CommandPermissionLevel,
  CustomCommandStatus,
  EntityComponentTypes,
  ItemStack,
  ItemTypes,
  Player,
  system,
  world,
} from "@minecraft/server";
import { ActionFormData, FormCancelationReason } from "@minecraft/server-ui";
import { itemIcons } from "./itemIcons.js";
import { allowsTarget, difficulties, type Difficulty } from "./difficulty.js";

const unavailable = new Set([
  "allow", "barrier", "bedrock", "border_block", "budding_amethyst", "chain_command_block",
  "chorus_plant", "command_block", "command_block_minecart", "deny", "end_portal_frame",
  "farmland", "frog_spawn", "frosted_ice", "grass_path", "jigsaw", "large_amethyst_bud",
  "medium_amethyst_bud", "mob_spawner", "petrified_oak_slab", "player_head", "reinforced_deepslate",
  "repeating_command_block", "small_amethyst_bud", "structure_block", "structure_void",
  "suspicious_gravel", "suspicious_sand", "trial_spawner", "vault",
]);

function isSurvivalItem(id: string) {
  if (!id.startsWith("minecraft:") || itemIcons[id] === undefined) return false;
  const name = id.slice("minecraft:".length);
  return !unavailable.has(name) && !name.endsWith("_spawn_egg")
    && !name.startsWith("light_block_") && !name.startsWith("infested_") && !name.startsWith("element_");
}

function itemIcon(id: string) {
  const rawId = itemIcons[id];
  return rawId === undefined ? undefined : `ris_${rawId}`;
}

const difficultyKey = "ris:difficulty";
const noRepeatsKey = "ris:no_repeats";
const usedKey = "ris:used_targets";
let usedTargets: Set<string> | undefined;
const targetsByDifficulty = new Map<Difficulty, string[]>();
const historyKey = "ris:history";
const roundKey = "ris:round";

type Round = { targetId: string; targetName: string; startTick: number };
type Result = { targetId: string; playerName: string | null; seconds: number; date: number };

let round: Round | undefined;

function elapsedSeconds(startTick: number) {
  return Math.floor((system.currentTick - startTick) / 20);
}

function saveRound() {
  if (!round) return;
  const elapsedTicks = system.currentTick - round.startTick;
  world.setDynamicProperty(roundKey, JSON.stringify({ targetId: round.targetId, elapsedTicks }));
}

function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

function tr(key: string, ...args: import("@minecraft/server").RawMessage[]) {
  const translate = "ris." + key;
  return args.length ? { translate, with: { rawtext: args } } : { translate };
}

function getHistory(): Result[] {
  const stored = world.getDynamicProperty(historyKey);
  return typeof stored === "string" ? JSON.parse(stored) : [];
}

function noRepeats() {
  return world.getDynamicProperty(noRepeatsKey) !== false;
}

function getUsedTargets() {
  if (!usedTargets) {
    const stored = world.getDynamicProperty(usedKey);
    usedTargets = new Set(typeof stored === "string" && stored
      ? stored.split(",").map(name => "minecraft:" + name)
      : getHistory().map(entry => entry.targetId));
  }
  return usedTargets;
}

function recordResult(playerName: string | null) {
  if (!round) return;
  const entry = {
    targetId: round.targetId,
    playerName,
    seconds: elapsedSeconds(round.startTick),
    date: Date.now(),
  };
  const used = getUsedTargets();
  if (!used.has(entry.targetId)) {
    used.add(entry.targetId);
    world.setDynamicProperty(usedKey, [...used].map(id => id.slice("minecraft:".length)).join(","));
  }
  const history = [entry, ...getHistory()].slice(0, 25);
  world.setDynamicProperty(historyKey, JSON.stringify(history));
  world.setDynamicProperty(roundKey, undefined);
}

function iconPrefix(id: string) {
  const icon = itemIcons[id];
  return { text: icon === undefined ? "" : `ris_${icon < 0 ? "-" : ""}${Math.abs(icon).toString().padStart(icon < 0 ? 4 : 5, "0")}` };
}

function completeRound(player: Player) {
  if (!round) return;
  const time = formatTime(elapsedSeconds(round.startTick));
  recordResult(player.name);
  const { targetId, targetName } = round;
  round = undefined;

  const message = {
    rawtext: [iconPrefix(targetId), tr("found", { text: player.name }, { translate: targetName }, { text: time })],
  };
  for (const participant of world.getAllPlayers()) {
    participant.sendMessage(message);
    participant.onScreenDisplay.setActionBar(message);
  }
}

function updateRound() {
  if (!round) return;

  const players = world.getAllPlayers();
  for (const player of players) {
    const inventory = player.getComponent(EntityComponentTypes.Inventory)?.container;
    if (!inventory) continue;

    for (let slot = 0; slot < inventory.size; slot++) {
      if (inventory.getItem(slot)?.typeId === round.targetId) {
        completeRound(player);
        return;
      }
    }
  }

  saveRound();
  const status = {
    rawtext: [
      iconPrefix(round.targetId),
      { translate: round.targetName },
      { text: `  |  ${formatTime(elapsedSeconds(round.startTick))}` },
    ],
  };
  for (const player of players) {
    player.onScreenDisplay.setActionBar(status);
  }
}

function getDifficulty(): Difficulty {
  const saved = world.getDynamicProperty(difficultyKey);
  return difficulties.find(level => level === saved) ?? "normal";
}

function getTargets(level: Difficulty) {
  let targets = targetsByDifficulty.get(level);
  if (!targets) {
    targets = ItemTypes.getAll().map(item => item.id).filter(id => isSurvivalItem(id) && allowsTarget(id, level));
    targetsByDifficulty.set(level, targets);
  }
  return targets;
}


function availableTargets(level: Difficulty) {
  const targets = getTargets(level);
  if (!noRepeats()) return targets;
  const used = getUsedTargets();
  return targets.filter(id => !used.has(id));
}

function startRound(player?: Player) {
  if (round) return;

  const targets = availableTargets(getDifficulty());
  if (!targets.length) {
    if (player?.isValid) player.sendMessage(tr("no_items"));
    else world.sendMessage(tr("no_items"));
    return;
  }
  const targetId = targets[Math.floor(Math.random() * targets.length)];
  round = { targetId, targetName: new ItemStack(targetId).localizationKey, startTick: system.currentTick };
  updateRound();
}

function stopRound() {
  if (!round) return;
  recordResult(null);

  round = undefined;
  for (const player of world.getAllPlayers()) {
    player.onScreenDisplay.setActionBar("");
    player.sendMessage(tr("stopped"));
  }
}

async function showForm(player: Player, form: ActionFormData) {
  try {
    if (!player.isValid) return;

    let response = await form.show(player);
    if (response.cancelationReason === FormCancelationReason.UserBusy) {
      await system.waitTicks(10);
      if (!player.isValid) return;

      response = await form.show(player);
      if (response.cancelationReason === FormCancelationReason.UserBusy && player.isValid) {
        player.sendMessage(tr("busy"));
      }
    }
    if (player.isValid && !response.canceled) return response;
  } catch (error) {
    if (player.isValid) console.warn(`Could not open the RIS menu: ${error}`);
  }
}

function itemName(itemId: string) {
  return { translate: new ItemStack(itemId).localizationKey };
}

async function chooseDifficulty(player: Player, current: Difficulty) {
  const form = new ActionFormData().title(tr("difficulty_title")).body(tr("difficulty_help"));
  for (const level of difficulties) {
    form.button(tr("difficulty_option", tr(level), { text: String(availableTargets(level).length) }));
  }
  const response = await showForm(player, form);
  if (response?.selection === undefined) return;
  const level = difficulties[response.selection];
  if (current !== getDifficulty()) {
    player.sendMessage(tr("changed"));
  } else if (level) {
    world.setDynamicProperty(difficultyKey, level);
  }
  await openSettings(player);
}

async function openSettings(player: Player) {
  const difficulty = getDifficulty();
  const excludeUsed = noRepeats();
  const form = new ActionFormData()
    .title(tr("settings"))
    .body(tr("settings_help"))
    .button(tr("difficulty", tr(difficulty)))
    .button(tr(excludeUsed ? "no_repeats_on" : "no_repeats_off"))
    .button(tr("back_menu"));
  const response = await showForm(player, form);
  if (response?.selection === 0) {
    await chooseDifficulty(player, difficulty);
  } else if (response?.selection === 1) {
    if (excludeUsed === noRepeats()) world.setDynamicProperty(noRepeatsKey, !excludeUsed);
    await openSettings(player);
  } else if (response?.selection === 2) {
    await openMenu(player);
  }
}

async function openMenu(player: Player, page = 0) {
  const displayedRound = round;
  const difficulty = getDifficulty();
  const excludeUsed = noRepeats();
  const archiveCount = world.getDynamicProperty("ris:history_pages");
  const pages = typeof archiveCount === "number" ? archiveCount + 1 : 1;
  const stored = page ? world.getDynamicProperty(`${historyKey}:${page}`) : undefined;
  const history: Result[] = typeof stored === "string" ? JSON.parse(stored) : getHistory();
  const body = [];

  if (displayedRound) {
    body.push(
      tr("target", itemName(displayedRound.targetId)),
      { text: `  |  ${formatTime(elapsedSeconds(displayedRound.startTick))}\n\n` },
    );
  }
  body.push(history.length ? tr("history") : tr("empty"));
  if (pages > 1) body.push({ text: `  (${page + 1}/${pages})` });

  const form = new ActionFormData()
    .title(tr("title"))
    .body({ rawtext: body })
    .button(displayedRound ? tr("stop") : tr("start"), displayedRound ? itemIcon(displayedRound.targetId) : undefined);
  form.button(tr("settings"));

  const links: number[] = [];
  if (pages > 1) {
    links.push((page + pages - 1) % pages, (page + 1) % pages);
    form.button(`<  ${links[0] + 1}/${pages}`);
    form.button(`${links[1] + 1}/${pages}  >`);
  }
  for (const entry of history) {
    const status = entry.playerName === null ? tr("cancelled") : { text: entry.playerName };
    form.button({
      rawtext: [
        itemName(entry.targetId),
        { text: "\n" }, status, { text: `  |  ${formatTime(entry.seconds)}` },
      ],
    }, itemIcon(entry.targetId));
  }

  const response = await showForm(player, form);
  const selection = response?.selection;
  if (selection === undefined) return;

  if (selection === 0) {
    if (round !== displayedRound || (!round && (difficulty !== getDifficulty() || excludeUsed !== noRepeats()))) {
      player.sendMessage(tr("changed"));
    } else if (displayedRound) {
      stopRound();
    } else {
      startRound(player);
    }
    return;
  }

  if (selection === 1) {
    void openSettings(player);
    return;
  }

  const index = selection - 2;
  if (index < links.length) {
    void openMenu(player, links[index]);
    return;
  }
  const entry = history[index - links.length];
  if (entry) void openResult(player, entry, page);
}

async function openResult(player: Player, entry: Result, page: number) {
  const result = entry.playerName
    ? [tr("completed"), { text: "\n" }, tr("winner", { text: entry.playerName })]
    : [tr("cancelled")];
  const date = new Date(entry.date).toISOString().slice(0, 16).replace("T", " ");
  const form = new ActionFormData()
    .title(itemName(entry.targetId))
    .body({ rawtext: [
      ...result,
      { text: "\n" }, tr("time", { text: formatTime(entry.seconds) }),
      { text: "\n" }, tr("date", { text: date + " UTC" }),
    ] })
    .button(tr("back"));

  const response = await showForm(player, form);
  if (response?.selection === 0) void openMenu(player, page);
}

system.beforeEvents.startup.subscribe(({ customCommandRegistry }) => {
  customCommandRegistry.registerCommand({
    name: "ris:menu",
    description: "commands.ris.menu.description",
    permissionLevel: CommandPermissionLevel.Any,
    cheatsRequired: false,
  }, ({ sourceEntity }) => {
    if (!(sourceEntity instanceof Player)) {
      return { status: CustomCommandStatus.Failure, message: "commands.ris.playersOnly" };
    }

    system.run(() => { void openMenu(sourceEntity); });
    return { status: CustomCommandStatus.Success };
  });

  customCommandRegistry.registerCommand({
    name: "ris:start",
    description: "commands.ris.start.description",
    permissionLevel: CommandPermissionLevel.Any,
    cheatsRequired: false,
  }, ({ sourceEntity }) => {
    system.run(() => startRound(sourceEntity instanceof Player ? sourceEntity : undefined));
    return { status: CustomCommandStatus.Success };
  });

  customCommandRegistry.registerCommand({
    name: "ris:stop",
    description: "commands.ris.stop.description",
    permissionLevel: CommandPermissionLevel.Any,
    cheatsRequired: false,
  }, () => {
    system.run(stopRound);
    return { status: CustomCommandStatus.Success };
  });
});

world.afterEvents.worldLoad.subscribe(() => {
  const stored = world.getDynamicProperty(roundKey);
  if (typeof stored !== "string") return;

  try {
    const saved = JSON.parse(stored);
    const { targetId } = saved;
    const elapsedTicks = saved.elapsedTicks ?? (Number.isSafeInteger(saved.startTick)
      ? Math.max(0, world.getAbsoluteTime() - saved.startTick) : undefined);
    if (typeof targetId === "string" && Number.isSafeInteger(elapsedTicks) && elapsedTicks >= 0 && ItemTypes.get(targetId)) {
      const startTick = system.currentTick - elapsedTicks;
      round = { targetId, targetName: new ItemStack(targetId).localizationKey, startTick };
      saveRound();
      return;
    }
  } catch (error) {
    console.warn(`Could not restore the RIS round: ${error}`);
  }
  world.setDynamicProperty(roundKey, undefined);
});

world.afterEvents.playerLeave.subscribe(saveRound);

world.afterEvents.playerInventoryItemChange.subscribe(({ player, itemStack }) => {
  if (round && itemStack?.typeId === round.targetId) {
    completeRound(player);
  }
});

system.runInterval(updateRound, 20);
