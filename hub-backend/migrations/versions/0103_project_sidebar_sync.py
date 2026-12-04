"""Keep empty account projects and each desktop's sidebar order across devices."""
from alembic import op
import sqlalchemy as sa


revision = "0103_project_sidebar_sync"
down_revision = "0102_account_work_notices"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("account_conversation_project", sa.Column(
        "share_empty", sa.Boolean(), server_default=sa.false(), nullable=False,
    ))
    op.create_table(
        "account_conversation_project_order",
        sa.Column("owner_user_id", sa.String(64), primary_key=True),
        sa.Column("client_id", sa.String(64), primary_key=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("project_ids", sa.JSON(), nullable=False),
    )


def downgrade():
    op.drop_table("account_conversation_project_order")
    op.drop_column("account_conversation_project", "share_empty")
