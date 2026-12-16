from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator


class APIModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class FavoriteCreate(APIModel):
    browser_user_id: UUID
    tool_id: StrictInt = Field(gt=0)


class UsageCreate(APIModel):
    tool_name: str = Field(min_length=1, max_length=80)

    @field_validator("tool_name")
    @classmethod
    def strip_tool_name(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("tool_name cannot be blank")
        return value


class FeedbackCreate(APIModel):
    message: str = Field(min_length=1, max_length=2000)
    rating: StrictInt = Field(default=5, ge=1, le=5)

    @field_validator("message")
    @classmethod
    def strip_message(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("message cannot be blank")
        return value


class ToolUpdate(APIModel):
    id: StrictInt = Field(gt=0)
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(min_length=1, max_length=240)

    @field_validator("name", "description")
    @classmethod
    def strip_required_text(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("value cannot be blank")
        return value
