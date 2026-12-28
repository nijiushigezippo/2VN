/** Only carry speakers from the immediately preceding, continuous conversation.
 * No inference from future mentions. Both exporters replay this same rule. */
export interface Actor {
  characterId: string;
  lastLine: number;
}
export interface Beat {
  ordinal: number;
  continuous: boolean;
  narration: string | null;
}
export function castForBeat<T extends Actor>(previous: T[], beat: Beat, speaker?: T): T[] {
  const { ordinal, narration } = beat;
  const shortBeat = narration !== null && narration.length <= 28 &&
    !/(?:离开|走进|走出[了去]|转身离去|退了出去|消失在|告辞离去)/u.test(narration);
  if (!speaker && !shortBeat) return [];
  const cast = beat.continuous ? previous.filter(actor => ordinal - actor.lastLine <= 6) : [];
  if (!speaker) return cast.some(actor => ordinal - actor.lastLine <= 2) ? cast : [];
  const slot = cast.findIndex(actor => actor.characterId === speaker.characterId);
  if (slot >= 0) cast[slot] = speaker;
  else if (cast.length < 3) cast.push(speaker);
  else {
    const oldest = Math.min(...cast.map(actor => actor.lastLine));
    cast[cast.findIndex(actor => actor.lastLine === oldest)] = speaker;
  }
  return cast;
}
