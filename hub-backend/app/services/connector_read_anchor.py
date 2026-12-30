"""Private equality marker for a freshly fetched managed row in the same chat."""

from .mcp_company_write import revision


def anchor(review, tool: str, key: int) -> str:
    # The per-turn ticket and random row ref never survive a lease. This
    # marker confers no authority and is never accepted as a request field.
    return revision(["connector-read-row-v1", review.owner, review.device, review.conversation,
                     review.subject_digest, review.instance, review.instance_revision,
                     review.policy_revision, review.definition, review.revision, tool, key])
