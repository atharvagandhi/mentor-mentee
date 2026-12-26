from pydantic import BaseModel, field_validator
from typing import Optional, List, Union


class AINotesRequest(BaseModel):
    """
    Schema for AI-generated meeting notes saved automatically
    when the mentor ends a meeting or edits a report.
    """
    topic: Optional[str] = ''
    description: Optional[str] = ''
    issuesDiscussed: Optional[str] = ''
    transcript: Optional[str] = ''
    extractedSentences: Optional[str] = ''
    actionItems: Optional[Union[str, List[str]]] = ''
    remedialMeasures: Optional[List[str]] = []
    tasks: Optional[List[str]] = []
    confidentialObservations: Optional[str] = ''
    confidentialNotes: Optional[str] = ''
    remarks: Optional[str] = ''
    # Risk intelligence fields
    riskSignals: Optional[List[str]] = []
    riskLevel: Optional[str] = 'NOT_ASSESSED'  # NOT_ASSESSED | LOW | MEDIUM | HIGH
    riskRecommendations: Optional[List[str]] = []
    requiresEscalation: Optional[bool] = False
    # Recording & metadata
    recordingUrl: Optional[str] = ''
    recordingDownloadUrl: Optional[str] = ''
    transcriptSource: Optional[str] = 'live-only'
    transcriptLength: Optional[int] = 0
    analysisVersion: Optional[int] = 0
    generatedAt: Optional[str] = None
    extractedAt: Optional[str] = None
    savedAt: Optional[str] = None
    generatedBy: Optional[str] = 'lumina-ai-auto'

    @field_validator('actionItems', mode='before')
    @classmethod
    def normalize_action_items(cls, value):
        if isinstance(value, list):
            return '\n'.join(str(item).strip() for item in value if str(item).strip())
        return '' if value is None else str(value)

    @field_validator('tasks', 'riskSignals', 'riskRecommendations', 'remedialMeasures', mode='before')
    @classmethod
    def normalize_string_list(cls, value):
        if not value:
            return []
        if isinstance(value, str):
            return [line.strip() for line in value.splitlines() if line.strip()]
        if isinstance(value, list):
            return [str(item).strip() for item in value if str(item).strip()]
        return []
