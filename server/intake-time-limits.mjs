const minute=60_000;
export const discussionLimits={total:30*minute,interview:8*minute,baseline:8*minute,search:12*minute,interfaceReview:8*minute};
export const extendedLocalLimits={...discussionLimits,total:80*minute,baseline:20*minute,search:25*minute};
export const highEffortSearch=effort=>effort==='max'||effort==='ultra';
