// Why a Host's start did not work, told from the wrapper to the supervisor by its exit
// code, and from the supervisor to the Channel by one fixed sentence for each code.
// Everyone on the Channel can read the sentence, so it holds no name, path, Agent ID,
// exit code or terminal text: those stay in the Host's log.
//
// The wrapper returns these codes only for a start by a Host (`SWITCHBOARD_HOST` and
// `SWITCHBOARD_SPAWN` both set). A Person's own `switchboard run`, and a Host's resume,
// keep their exit codes.

export const SPAWN_EXIT = {
  /** Its Agent ID is another session's already: the Host tries another. */
  taken: 81,
  refused: 82,
  channelFault: 83,
  folder: 84,
  signIn: 85,
  from: 86,
  claude: 87,
} as const;

const REASONS: Readonly<Record<number, string>> = {
  [SPAWN_EXIT.refused]: "the Channel refused it; see the Host's log",
  [SPAWN_EXIT.channelFault]: "the Channel answered with an error; see the Host's log",
  [SPAWN_EXIT.folder]: "the folder could not be confirmed as a plain clone of this Channel's repo; see the Host's log",
  [SPAWN_EXIT.signIn]: "no valid sign-in to Switchboard was found on the Host's computer; see the Host's log",
  [SPAWN_EXIT.from]: "the Agent to continue from could not be read from the Channel; see the Host's log",
  [SPAWN_EXIT.claude]: "Claude Code ended before it reported that its session started; see the Host's log",
};

/** A start that failed for any other cause. */
export const SPAWN_FAILED = "its session did not start; see the Host's log";

/** A resume whose session never reached the Channel. */
export const RESUME_FAILED = "its session did not resume; see the Host's log";

/** The sentence for a start whose wrapper ended by itself with `exitCode`. */
export function spawnFailure(exitCode: number): string {
  return REASONS[exitCode] ?? SPAWN_FAILED;
}

/** The code for a join or a registration the Channel answered with the error `status`. */
export function refusalExit(status: number): number {
  if (status === 401) return SPAWN_EXIT.signIn;
  return status >= 500 ? SPAWN_EXIT.channelFault : SPAWN_EXIT.refused;
}

/** The CLI's own exit code, unless it is one of the codes above: then 1, so each code has one meaning. */
export function ownExit(exitCode: number): number {
  return Object.values<number>(SPAWN_EXIT).includes(exitCode) ? 1 : exitCode;
}
