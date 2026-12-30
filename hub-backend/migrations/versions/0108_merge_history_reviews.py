"""Join cloud history and connector reviews without rewriting their applied migrations."""
revision = "0108_merge_history_reviews"
down_revision = ("0106_cloud_history_hide", "0107_merge_publisher_reviews")
branch_labels = None
depends_on = None


def upgrade():
    pass


def downgrade():
    pass
