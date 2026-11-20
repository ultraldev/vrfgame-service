import { readFile } from 'node:fs/promises'
import path from 'node:path'

import Handlebars from 'handlebars'
import { Resend } from 'resend'
import type { CreateEmailOptions, CreateEmailResponse } from 'resend'

import type { AppConfig } from '@/lib/config'
import { domainError } from '@/lib/domain-errors'

const PRODUCT_NAME = 'VRF Game'

interface AuthEmailInput {
  email: string
  name: string
  url: string
}

interface AuthTemplateData {
  name: string
  productName: string
  url: string
  year: number
}

export interface EmailTransport {
  send: (payload: CreateEmailOptions) => Promise<CreateEmailResponse>
}

interface EmailTemplate {
  html: Handlebars.TemplateDelegate<AuthTemplateData>
  subject: string
  text: Handlebars.TemplateDelegate<AuthTemplateData>
}

interface EmailTemplates {
  resetPassword: EmailTemplate
  verifyEmail: EmailTemplate
}

function templateRoot(config: AppConfig) {
  return config.emailDelivery?.templateDir ?? path.join(process.cwd(), 'emails')
}

function readTemplate(root: string, filename: string) {
  return readFile(path.join(root, filename), 'utf-8')
}

async function loadTemplates(config: AppConfig): Promise<EmailTemplates> {
  const root = templateRoot(config)
  const html = Handlebars.create()
  const text = Handlebars.create()
  const [layout, verifyHtml, verifyText, resetHtml, resetText] =
    await Promise.all([
      readTemplate(root, 'partials/auth-layout.html'),
      readTemplate(root, 'verify-email.html'),
      readTemplate(root, 'verify-email.txt'),
      readTemplate(root, 'reset-password.html'),
      readTemplate(root, 'reset-password.txt'),
    ])
  html.registerPartial('auth-layout', layout)

  return {
    resetPassword: {
      html: html.compile(resetHtml, {
        knownHelpersOnly: true,
        strict: true,
      }),
      subject: `Reset your ${PRODUCT_NAME} password`,
      text: text.compile(resetText, {
        noEscape: true,
        strict: true,
      }),
    },
    verifyEmail: {
      html: html.compile(verifyHtml, {
        knownHelpersOnly: true,
        strict: true,
      }),
      subject: `Verify your email for ${PRODUCT_NAME}`,
      text: text.compile(verifyText, {
        noEscape: true,
        strict: true,
      }),
    },
  }
}

function resendTransport(
  config: NonNullable<AppConfig['emailDelivery']>,
): EmailTransport {
  const resend = new Resend(config.apiKey)
  return {
    send: (payload) => resend.emails.send(payload),
  }
}

export function createEmailService(
  config: AppConfig,
  transport?: EmailTransport,
) {
  let templatesPromise: Promise<EmailTemplates> | null = null
  const delivery = config.emailDelivery
  const configuredTransport =
    transport ?? (delivery ? resendTransport(delivery) : null)

  async function templates() {
    if (!templatesPromise) {
      templatesPromise = loadTemplates(config)
    }
    try {
      return await templatesPromise
    } catch (error) {
      templatesPromise = null
      throw error
    }
  }

  async function sendEmail(input: {
    email: string
    name: string
    template: EmailTemplate
    url: string
  }) {
    if (!delivery || !configuredTransport) {
      throw domainError(503, 'Email delivery is not configured')
    }

    const data: AuthTemplateData = {
      name: input.name || input.email,
      productName: PRODUCT_NAME,
      url: input.url,
      year: new Date().getUTCFullYear(),
    }
    let result: CreateEmailResponse
    try {
      result = await configuredTransport.send({
        from: delivery.from,
        html: input.template.html(data),
        subject: input.template.subject,
        text: input.template.text(data),
        to: input.email,
      })
    } catch (error) {
      throw domainError(502, 'Email provider request failed', { cause: error })
    }
    if (result.error) {
      throw domainError(
        502,
        result.error.message || 'Email provider rejected the message',
      )
    }
  }

  return {
    async sendPasswordResetEmail(input: AuthEmailInput) {
      const loaded = await templates()
      await sendEmail({
        ...input,
        template: loaded.resetPassword,
      })
    },
    async sendVerificationEmail(input: AuthEmailInput) {
      const loaded = await templates()
      await sendEmail({
        ...input,
        template: loaded.verifyEmail,
      })
    },
  }
}
