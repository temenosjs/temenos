import { currentUser, ForbiddenException } from 'temenos'

// A guard is a plain function that throws when the request must not go on.
// Use it on a route:  .get('/', handler, { beforeHandle: {{camel}} })
export function {{camel}}() {
  const user = currentUser()
  // Replace this with your rule.
  if (!user) throw new ForbiddenException('Not allowed')
}
