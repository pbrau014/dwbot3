export function getQuestionnaireDefaultAnswer(question) {
  if (question?.answerType === 'choice' && typeof question.defaultChoiceId === 'string') {
    return Object.freeze({ choiceId: question.defaultChoiceId });
  }
  if (question?.answerType === 'multi' && Array.isArray(question.defaultChoiceIds)) {
    return Object.freeze(question.defaultChoiceIds.map((choiceId) => Object.freeze({ choiceId })));
  }
  return undefined;
}
