import { settings } from "@/stores/settings"
import { ratingSourcesKey } from "@/utils/rating-sources"

export const ratingSources = () => ratingSourcesKey(settings.value.General)

export const locale = () => document.documentElement.lang || navigator?.language || "en-US"
