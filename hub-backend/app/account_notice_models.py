from datetime import datetime

from sqlalchemy import DateTime, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


class AccountNotice(Base):
    """Work event references and the account's monotonically consumed receipt phase."""
    __tablename__ = "account_work_notice"
    __table_args__ = (Index("ix_account_work_notice_page", "user_id", "at", "id"),)
    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    id: Mapped[str] = mapped_column(String(256), primary_key=True)
    kind: Mapped[str] = mapped_column(String(32))
    task_id: Mapped[str | None] = mapped_column(String(36))
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    read_level: Mapped[int] = mapped_column(Integer, default=0)
    dismissed_level: Mapped[int] = mapped_column(Integer, default=0)
