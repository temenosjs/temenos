import { apiClient } from 'temenos/frontend'
import type { Api } from './api.gen'

export const api = apiClient<Api>()
