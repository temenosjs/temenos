import { defineProjectConfig } from 'temenos/cli'

export default defineProjectConfig({
  // @if validation=zod
  validation: 'zod',
  // @else
  validation: 'typebox',
  // @end
})
