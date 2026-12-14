/**
 * Prompt starters for AI sound generation, written for a modern military RTS (tanks, IFVs, attack
 * helicopters, jets, infantry weapons, air defence, radio and UI). Loops are generated a little longer
 * than needed so the app can crossfade the end into the start.
 */
export interface PromptPreset {
  name: string;
  group: string;
  prompt: string;
  seconds: number;
  /** Make the result loop cleanly after generating (engines, rotors, ambience). */
  loop?: boolean;
}

export const DEFAULT_NEGATIVE = "music, melody, speech, singing, low quality, distorted, muffled, clipping";

export const PROMPT_PRESETS: PromptPreset[] = [
  // Weapons
  { group: "Weapons", name: "Tank main gun", seconds: 4, prompt: "120mm tank cannon firing, huge low boom, sharp muzzle blast, short metallic ring, outdoor echo, close up" },
  { group: "Weapons", name: "Autocannon burst", seconds: 3, prompt: "25mm autocannon firing a short burst of five rounds, heavy mechanical thumps, brass casings, outdoors" },
  { group: "Weapons", name: "Assault rifle burst", seconds: 2, prompt: "assault rifle firing a three round burst, sharp crack, punchy, outdoor slapback, close perspective" },
  { group: "Weapons", name: "Light machine gun", seconds: 3, prompt: "light machine gun firing a sustained burst, rapid rhythmic shots, outdoor reflections" },
  { group: "Weapons", name: "Distant gunfire", seconds: 6, prompt: "distant small arms gunfire across a battlefield, scattered bursts, far away, rolling echo" },
  { group: "Weapons", name: "Missile launch", seconds: 4, prompt: "surface to air missile launch, ignition pop then loud rocket roar moving away, whoosh" },
  { group: "Weapons", name: "Air defence intercept", seconds: 4, prompt: "missile intercept explosion high in the sky, sharp bang with long rumbling tail, distant" },
  { group: "Weapons", name: "Reload", seconds: 2, prompt: "rifle magazine reload, metallic clicks, bolt pulled back and released, close up, dry" },

  // Explosions and impacts
  { group: "Explosions and impacts", name: "Big explosion", seconds: 5, prompt: "large explosion, deep boom, debris falling, long rumbling tail, cinematic" },
  { group: "Explosions and impacts", name: "Autocannon impacts", seconds: 3, prompt: "autocannon shells hitting an armored vehicle, metallic impacts, sparks, small explosions" },
  { group: "Explosions and impacts", name: "Armour hit", seconds: 3, prompt: "tank shell hitting thick steel armor, loud metallic clang and crunch, ringing" },
  { group: "Explosions and impacts", name: "Building collapse", seconds: 6, prompt: "concrete building collapsing after an explosion, rubble crumbling, dust, heavy debris" },
  { group: "Explosions and impacts", name: "Artillery far", seconds: 6, prompt: "distant artillery shelling, muffled booms, low frequency rumble rolling across hills" },

  // Vehicles (loops)
  { group: "Vehicles", name: "Tank turbine idle (loop)", seconds: 10, loop: true, prompt: "main battle tank gas turbine engine idling, steady high whine with low rumble, constant, no movement" },
  { group: "Vehicles", name: "Tank moving (loop)", seconds: 10, loop: true, prompt: "main battle tank driving at steady speed, turbine engine under load, clanking metal tracks, constant" },
  { group: "Vehicles", name: "IFV diesel idle (loop)", seconds: 10, loop: true, prompt: "infantry fighting vehicle diesel engine idling, steady chugging, constant, no movement" },
  { group: "Vehicles", name: "IFV moving (loop)", seconds: 10, loop: true, prompt: "tracked armored vehicle driving steadily, diesel engine under load, track squeak and rattle, constant" },
  { group: "Vehicles", name: "Turret traverse", seconds: 3, prompt: "tank turret rotating, electric hydraulic whir, mechanical servo, stops with a clunk" },
  { group: "Vehicles", name: "Truck pass by", seconds: 6, prompt: "military truck driving past from left to right, diesel engine, gravel road" },

  // Aircraft
  { group: "Aircraft", name: "Attack helicopter hover (loop)", seconds: 10, loop: true, prompt: "attack helicopter hovering, steady rotor blade thump, turbine whine, constant, no movement" },
  { group: "Aircraft", name: "Helicopter flyover", seconds: 8, prompt: "military helicopter flying overhead, rotor thumping approaching then passing and fading away" },
  { group: "Aircraft", name: "Jet flyby", seconds: 8, prompt: "fighter jet low flyby, roaring engine approaching fast, loud pass overhead, doppler, fading away" },
  { group: "Aircraft", name: "Jet engine loop", seconds: 10, loop: true, prompt: "fighter jet engine running steadily, loud turbine roar and whine, constant, no movement" },
  { group: "Aircraft", name: "Sonic rumble", seconds: 6, prompt: "distant jet engine rumble high in the sky, low roar slowly passing" },

  // Ambience (loops)
  { group: "Ambience", name: "Battlefield ambience (loop)", seconds: 20, loop: true, prompt: "distant battlefield ambience, faraway explosions and gunfire, wind, no music" },
  { group: "Ambience", name: "Desert wind (loop)", seconds: 20, loop: true, prompt: "dry desert wind, sand blowing, steady, no voices" },
  { group: "Ambience", name: "Forest night (loop)", seconds: 20, loop: true, prompt: "forest at night, crickets, light wind in trees, calm, no voices" },
  { group: "Ambience", name: "Command post (loop)", seconds: 20, loop: true, prompt: "military command tent interior, computer hum, distant radio chatter, generator outside, no clear speech" },
  { group: "Ambience", name: "Rain on metal (loop)", seconds: 20, loop: true, prompt: "steady rain falling on a metal vehicle roof, constant" },

  // Radio and UI
  { group: "Radio and UI", name: "Radio squelch", seconds: 1, prompt: "military radio push to talk squelch, short static burst and click" },
  { group: "Radio and UI", name: "Radio static (loop)", seconds: 8, loop: true, prompt: "radio static noise with faint interference, constant, no speech" },
  { group: "Radio and UI", name: "UI click", seconds: 1, prompt: "short clean user interface click, crisp, modern military menu, single tick" },
  { group: "Radio and UI", name: "UI confirm", seconds: 1.5, prompt: "user interface confirm sound, short digital beep, military tactical display" },
  { group: "Radio and UI", name: "Unit selected", seconds: 1.5, prompt: "short tactical computer select sound, soft digital chirp, military interface" },
  { group: "Radio and UI", name: "Alert alarm", seconds: 3, prompt: "military warning alarm, two tone electronic alert beeps, urgent" },
];

export const PROMPT_GROUPS = [...new Set(PROMPT_PRESETS.map((p) => p.group))];
