"""Store account-scoped work notice references and receipt acknowledgements."""
from alembic import op
import sqlalchemy as sa

revision = "0102_account_work_notices"
down_revision = "0101_mcp_task_create_receipts"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("account_work_notice",
                    sa.Column("user_id", sa.String(36), primary_key=True),
                    sa.Column("id", sa.String(256), primary_key=True),
                    sa.Column("kind", sa.String(32), nullable=False),
                    sa.Column("task_id", sa.String(36)),
                    sa.Column("at", sa.DateTime(timezone=True), nullable=False),
                    sa.Column("read_level", sa.Integer(), nullable=False),
                    sa.Column("dismissed_level", sa.Integer(), nullable=False))
    op.create_index("ix_account_work_notice_page", "account_work_notice", ["user_id", "at", "id"])


def downgrade():
    op.drop_table("account_work_notice")
