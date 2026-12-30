"""Versioned decisions for Hub-managed connector declarations."""
from alembic import op
import sqlalchemy as sa

revision = "0105_connector_reviews"
down_revision = "0104_plugin_cover_image"
branch_labels = None
depends_on = None


def upgrade():
    # Initial schema adoption can already have created the model.
    if sa.inspect(op.get_bind()).has_table("connector_review"):
        return
    op.create_table(
        "connector_review",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("connector_id", sa.String(128), nullable=False),
        sa.Column("version", sa.String(64), nullable=False),
        sa.Column("definition", sa.String(64), nullable=False),
        sa.Column("declaration", sa.JSON(), nullable=False),
        sa.Column("report", sa.JSON(), nullable=False),
        sa.Column("submitted_by", sa.String(36), nullable=False),
        sa.Column("submitter_name", sa.String(64), nullable=False),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("lane", sa.String(16)),
        sa.Column("provider", sa.String(128), nullable=False),
        sa.Column("target_id", sa.String(64), nullable=False),
        sa.Column("legacy_targets", sa.JSON(none_as_null=True)),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("events", sa.JSON(), nullable=False),
        sa.UniqueConstraint("connector_id", "lane", name="uq_connector_review_lane"),
    )
    op.create_index("ix_connector_review_submitted_by", "connector_review", ["submitted_by"])


def downgrade():
    op.drop_table("connector_review")
