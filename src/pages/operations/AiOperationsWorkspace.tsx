import { AiRecordWorkspace } from './AiRecordWorkspace'
import { AiTrainingRulesWorkspace } from './MatchingRuleWorkspace'

export function AiJobQueueWorkspace() { return <AiRecordWorkspace view="queue" /> }
export function AiRecognitionWorkspace() { return <AiRecordWorkspace view="recognition" /> }
export function AiVoucherSuggestionWorkspace() { return <AiRecordWorkspace view="suggestions" /> }
export function AiRuleTrainingWorkspace() { return <AiTrainingRulesWorkspace /> }
