
// What every socket in a {{name}} room hears. Publish it with:
// realtime.publish({{camel}}Messages, { from, text }, { to: { room } })
export const {{camel}}Messages = defineChannel(
  '{{name}}-message',
  t.Object({ from: t.String(), text: t.String(), at: t.String() }),
)
