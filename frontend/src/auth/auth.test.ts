import { describe, expect, it } from 'vitest'
import { appUrl, configFromEnv } from './config'
import { parseEvents } from '../sim/eventStream'

describe('auth config', () => {
  it('uses build-time values when both are set', () => {
    expect(configFromEnv({ VITE_AUTH_ISSUER: 'https://kc/auth/realms/koralle/', VITE_AUTH_CLIENT_ID: 'koralle-builder' })).toEqual({
      issuer: 'https://kc/auth/realms/koralle',
      clientId: 'koralle-builder',
      required: true,
    })
    expect(configFromEnv({ VITE_AUTH_ISSUER: 'x', VITE_AUTH_CLIENT_ID: 'y', VITE_AUTH_REQUIRED: 'false' })?.required).toBe(false)
  })
  it('asks the backend when nothing is set and can be switched off', () => {
    expect(configFromEnv({})).toBeUndefined()
    expect(configFromEnv({ VITE_AUTH: 'off', VITE_AUTH_ISSUER: 'x', VITE_AUTH_CLIENT_ID: 'y' })).toBeNull()
  })
  it('redirects back to the app path without query', () => {
    expect(appUrl({ origin: 'https://vm.example', pathname: '/builder/' })).toBe('https://vm.example/builder/')
    expect(appUrl({ origin: 'http://localhost:5173', pathname: '/index.html' })).toBe('http://localhost:5173/')
  })
})

describe('event stream parser', () => {
  it('splits events, ignores pings and keeps the unfinished rest', () => {
    const got: [string, string][] = []
    const rest = parseEvents(': ping\n\ndata: {"a":1}\n\nevent: closed\ndata: {}\n\ndata: {"b"', (e, d) => got.push([e, d]))
    expect(got).toEqual([
      ['message', '{"a":1}'],
      ['closed', '{}'],
    ])
    expect(rest).toBe('data: {"b"')
    parseEvents(rest + ':2}\r\n\r\n', (e, d) => got.push([e, d]))
    expect(got[2]).toEqual(['message', '{"b":2}'])
  })
})
