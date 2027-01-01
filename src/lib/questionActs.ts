// The quick actions on a question card (lib/question.ts), run on the Pi.
import { useSyncExternalStore } from 'react'
import { QuestionActs, type QuestionApi, type QuestionTaps } from './question'
import { postAction } from './voice/context'

/** An object so the design library can answer in the Pi's place. */
export const questionApi: QuestionApi = {
  send: (id, text) => postAction({ kind: 'question', id, text }),
  react: (id, on) => postAction({ kind: 'question', act: 'react', id, on }),
  remind: (id, on) => postAction({ kind: 'question', act: 'remind', id, on }),
}

export const questionActs = new QuestionActs({
  send: (...a) => questionApi.send(...a), react: (...a) => questionApi.react(...a), remind: (...a) => questionApi.remind(...a),
})
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') questionActs.flush() })

export const useQuestionTaps = (id: string): QuestionTaps => useSyncExternalStore(questionActs.subscribe, () => questionActs.get(id))
