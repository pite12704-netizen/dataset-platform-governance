"""Evaluation answers are internal evidence, not a version-wide training grant.

Classification comes from durable evaluation references rather than filenames.
It also protects historical truth assets without guessing from arbitrary names.
"""
from sqlalchemy import select, or_

from .models import Asset, Dataset, GovernanceReport, Job, Version,EvaluationSet
from .policy import manage_dataset, can_read_content


def truth_condition():
    return or_(Asset.is_eval_truth.is_(True),
        select(EvaluationSet.id).where(EvaluationSet.truth_asset_id==Asset.id).exists())


def is_truth(db,asset):
    if getattr(asset, 'is_eval_truth', False):
        return True
    return bool(db.scalar(select(EvaluationSet.id).where(EvaluationSet.truth_asset_id==asset.id).limit(1)))


def can_read_asset(db,user,asset,settings):
    version=db.get(Version,asset.version_id)
    return can_read_content(db,user,version,settings) and (manage_dataset(db,user,db.get(Dataset,version.dataset_id)) or not is_truth(db,asset))
