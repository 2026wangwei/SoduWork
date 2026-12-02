"""Persist workflow polling order across Hub restarts and replicas."""

import sqlalchemy as sa
from alembic import op

revision = "0100_workflow_poll_fairness"
down_revision = "0099_schedule_installation_reset"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "automation_workflow_run", sa.Column("last_polled_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade():
    op.drop_column("automation_workflow_run", "last_polled_at")
