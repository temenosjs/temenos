#!/usr/bin/env bun
import { generateVapidKeys } from './vapid'

const { publicKey, privateKey } = generateVapidKeys()
console.log(`VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}`)
