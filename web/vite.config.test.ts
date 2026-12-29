import { describe, expect, it } from 'vitest'
import { resolveBase } from './vite.config'

describe('resolveBase', () => {
  it('derives the GitHub Pages base from the repository name', () => {
    expect(resolveBase('build', { GITHUB_REPOSITORY: 'foo/bar' })).toBe('/bar/')
  })

  it('keeps serve at the root for dev and tests', () => {
    expect(resolveBase('serve', { GITHUB_REPOSITORY: 'foo/bar' })).toBe('/')
  })

  it('prefers an explicit VITE_BASE override', () => {
    expect(resolveBase('build', { GITHUB_REPOSITORY: 'foo/bar', VITE_BASE: '/x/' })).toBe('/x/')
  })

  it('normalizes a bare VITE_BASE name to leading and trailing slashes', () => {
    expect(resolveBase('build', { VITE_BASE: 'dictbee' })).toBe('/dictbee/')
  })

  it('adds the missing trailing slash to a slashed VITE_BASE', () => {
    expect(resolveBase('build', { VITE_BASE: '/dictbee' })).toBe('/dictbee/')
  })

  it('adds the missing trailing slash to an HTTP CDN base', () => {
    expect(resolveBase('build', { VITE_BASE: 'https://cdn.example.com/x' })).toBe('https://cdn.example.com/x/')
  })

  it('keeps an explicit user-site root base when deploying to me.github.io', () => {
    expect(resolveBase('build', { GITHUB_REPOSITORY: 'me/me.github.io', VITE_BASE: '/' })).toBe('/')
  })
})
