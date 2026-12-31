// Send on a question card (lib/question.ts).
import { postAction, type ActionResult } from './voice/context'

/** An object so the design library can answer in the Pi's place. */
export const questionApi = {
  send: (id: string, text: string): Promise<ActionResult> => postAction({ kind: 'question', id, text }),
}
