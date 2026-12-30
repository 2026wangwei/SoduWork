"""Partition browser metadata and preserve existing managed MCP reviews."""
from alembic import op
import sqlalchemy as sa

revision = "0106_browser_reviews"
down_revision = "0105_connector_reviews"
branch_labels = None
depends_on = None


def upgrade():
    # A baseline database may have been created from current ORM metadata.
    present = {col["name"] for col in sa.inspect(op.get_bind()).get_columns("connector_review")}
    for column in (
        sa.Column("driver", sa.String(32), nullable=False, server_default="mcp.http/1"),
        sa.Column("site", sa.String(16), nullable=False, server_default=""),
        sa.Column("browser_policy", sa.JSON(none_as_null=True), nullable=True),
    ):
        if column.name not in present:
            op.add_column("connector_review", column)


def downgrade():
    # An old Hub would interpret browser history as MCP reviews. Never erase
    # this distinction or silently discard approval and revocation history.
    if op.get_bind().execute(sa.text(
        "SELECT 1 FROM connector_review WHERE driver <> 'mcp.http/1' LIMIT 1"
    )).first():
        raise RuntimeError("Browser review history requires 0106_browser_reviews")
    with op.batch_alter_table("connector_review") as batch:
        for name in ("browser_policy", "site", "driver"):
            batch.drop_column(name)
