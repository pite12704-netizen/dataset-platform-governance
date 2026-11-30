"""add email_verification_codes table for in-form 6-digit registration codes

Revision ID: 8f3a9c1e5b20
Revises: e24b7c91d602
Create Date: 2026-11-29 11:25:00.000000
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import DATETIME

revision = "8f3a9c1e5b20"
down_revision = "e24b7c91d602"
branch_labels = None
depends_on = None

DT = sa.DateTime().with_variant(DATETIME(fsp=6), "mysql")


def upgrade():
    op.create_table(
        "email_verification_codes",
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("kind", sa.String(length=30), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("expires_at", DT, nullable=False),
        sa.Column("used_at", DT, nullable=True),
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_email_verification_codes_created_at"), "email_verification_codes", ["created_at"], unique=False)
    op.create_index(op.f("ix_email_verification_codes_email"), "email_verification_codes", ["email"], unique=False)
    op.create_index(
        "ix_email_codes_email_kind_created",
        "email_verification_codes",
        ["email", "kind", "created_at"],
        unique=False,
    )


def downgrade():
    op.drop_index("ix_email_codes_email_kind_created", table_name="email_verification_codes")
    op.drop_index(op.f("ix_email_verification_codes_email"), table_name="email_verification_codes")
    op.drop_index(op.f("ix_email_verification_codes_created_at"), table_name="email_verification_codes")
    op.drop_table("email_verification_codes")
